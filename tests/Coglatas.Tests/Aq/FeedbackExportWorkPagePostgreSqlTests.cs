using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Infrastructure.Persistence.SurveyFeedback;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Tests.Aq;

public sealed partial class FeedbackExportWorkExecutorPostgreSqlTests
{
    [PostgreSqlFact]
    public Task WorkPagesAdvancePastDeniedWorkAndRetryWithFreshAttemptScopes() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var denied = await SeedAsync(database, host, project, activity, Now.AddMinutes(3));
            var allowed = await SeedAsync(database, host, project, activity, Now.AddMinutes(6));
            var retry = await SeedAsync(database, host, project, activity, Now.AddMinutes(7));
            var legacy = await SeedAsync(database, host, project, activity, Now.AddMinutes(9));
            var deniedKey = Key(denied);
            var allowedKey = Key(allowed);
            var retryKey = Key(retry);
            var tenant = deniedKey.TenantId;
            var requester = deniedKey.RequesterId;
            var clock = new TestClock();
            var token = CancellationToken.None;
            await using var writer = CreateTenantContext(database, tenant);
            var store = new EfFeedbackExportExecutionStore(writer, clock);
            var original = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryQueueAsync(deniedKey, token));
            Assert.NotNull(await store.TryQueueAsync(allowedKey, token));
            Assert.NotNull(await store.TryQueueAsync(retryKey, token));

            var storage = new FeedbackExportArtifactStorageTests.TestStorage { FailSaveNumber = 5 };
            var sources = new Dictionary<FeedbackExportExecutionKey, SyntheticSource>
            {
                [deniedKey] = new SyntheticSource(denied) { Allow = () => false },
                [allowedKey] = new SyntheticSource(allowed),
                [retryKey] = new SyntheticSource(retry)
            };
            var factory = new NativePageScopeFactory(database, sources, storage, clock);
            await using var reader = CreateTenantContext(database, tenant);
            var worker = new FeedbackExportWorkPage(new EfFeedbackExportPendingWork(reader, clock), factory);
            Assert.Equal(default, await worker.RunPageAsync(tenant, Guid.NewGuid(), Lease, 2, null, 2, token));
            Assert.Empty(factory.Opened);

            var first = await worker.RunPageAsync(tenant, requester, Lease, 2, null, 2, token);
            var position = new FeedbackExportPendingWorkPosition(allowedKey, allowed.Request.ExpiresAtUtc, 2);
            Assert.Equal(new FeedbackExportWorkPageResult(2, 0, 1, 0, 0, 1, 0, 0, position), first);
            Assert.Equal(new[] { deniedKey, allowedKey }, factory.Opened.ToArray());
            Assert.Equal(factory.Opened.ToArray(), factory.Disposed.ToArray());

            var next = await worker.RunPageAsync(tenant, requester, Lease, 2, first.Continuation, 2, token);
            Assert.Equal(new FeedbackExportWorkPageResult(1, 0, 0, 0, 0, 0, 1, 0, null), next);
            var queued = Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(retryKey, token));
            Assert.Equal(SurveyFeedbackExportExecutionState.Queued, queued.State);
            Assert.Equal(1, queued.AttemptCount);
            Assert.Equal(5, storage.Saves);
            Assert.Equal(4, storage.Files.Count);

            // A new sweep revisits the denied and retry-queued requests. The
            // prior Ready request is excluded, and the denied request still
            // cannot claim work. Each attempt owns a new database context.
            storage.FailSaveNumber = null;
            await using var restartedReader = CreateTenantContext(database, tenant);
            var restarted = new FeedbackExportWorkPage(new EfFeedbackExportPendingWork(restartedReader, clock), factory);
            var final = await restarted.RunPageAsync(tenant, requester, Lease, 2, null, 10, token);
            Assert.Equal(new FeedbackExportWorkPageResult(2, 0, 1, 0, 0, 1, 0, 0, null), final);
            Assert.Equal(new[] { deniedKey, allowedKey, retryKey, deniedKey, retryKey }, factory.Opened.ToArray());
            Assert.Equal(factory.Opened.ToArray(), factory.Disposed.ToArray());
            Assert.Equal(0, factory.Active);

            var stillDenied = Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(deniedKey, token));
            Assert.Equal(original.VersionNo, stillDenied.VersionNo);
            Assert.Equal(0, stillDenied.AttemptCount);
            Assert.Equal(SurveyFeedbackExportExecutionState.Queued, stillDenied.State);
            var firstReady = Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(allowedKey, token));
            var secondReady = Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(retryKey, token));
            Assert.Equal(SurveyFeedbackExportExecutionState.Ready, firstReady.State);
            Assert.Equal(SurveyFeedbackExportExecutionState.Ready, secondReady.State);
            Assert.Equal(1, firstReady.AttemptCount);
            Assert.Equal(2, secondReady.AttemptCount);
            Assert.Equal(4, firstReady.Artifacts.Count);
            Assert.Equal(4, secondReady.Artifacts.Count);
            Assert.Equal(9, storage.Saves);
            Assert.Equal(8, storage.Files.Count);
            Assert.Equal(0, storage.Deletes);
            Assert.Null(await store.ReadAsync(Key(legacy), token));
            Assert.Equal(12, await reader.Set<SurveyFeedbackExportArtifactReservation>().CountAsync(token));
        });

    // Real isolated EF scopes and executor with the existing synthetic source.
    // This is not a production authority or background session adapter.
    private sealed class NativePageScopeFactory(string database,
        IReadOnlyDictionary<FeedbackExportExecutionKey, SyntheticSource> sources,
        FeedbackExportArtifactStorageTests.TestStorage storage, IClock clock) : IFeedbackExportWorkAttemptScopeFactory
    {
        public List<FeedbackExportExecutionKey> Opened { get; } = [];
        public List<FeedbackExportExecutionKey> Disposed { get; } = [];
        public int Active { get; private set; }

        public async Task<IFeedbackExportWorkAttemptScope> OpenAsync(FeedbackExportExecutionKey key, CancellationToken token)
        {
            token.ThrowIfCancellationRequested();
            Assert.Equal(0, Active);
            var source = sources[key];
            var db = CreateTenantContext(database, key.TenantId);
            try
            {
                var executor = CreateExecutor(db, source, storage, clock);
                Opened.Add(key);
                Active++;
                return new Attempt(this, key, db, executor);
            }
            catch
            {
                await db.DisposeAsync();
                throw;
            }
        }

        private sealed class Attempt(NativePageScopeFactory owner, FeedbackExportExecutionKey key,
            AppDbContext db, FeedbackExportWorkExecutor executor) : IFeedbackExportWorkAttemptScope
        {
            public Task<FeedbackExportAttemptOutcome> RunOnceAsync(TimeSpan lease, int maximumAttempts, CancellationToken token) =>
                executor.RunOnceAsync(key, lease, maximumAttempts, token);

            public async ValueTask DisposeAsync()
            {
                await db.DisposeAsync();
                owner.Active--;
                owner.Disposed.Add(key);
            }
        }
    }
}
