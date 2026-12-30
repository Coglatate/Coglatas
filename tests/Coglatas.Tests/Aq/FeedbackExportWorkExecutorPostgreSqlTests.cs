using System.Data.Common;
using System.Text.Json;
using Coglatas.Application.Common;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Common.Tenancy;
using Coglatas.Application.Security.Redaction;
using Coglatas.Application.SurveyFeedback;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Infrastructure.Persistence.SurveyFeedback;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using AdmissionHost = Coglatas.Tests.PostgreSql.ConversationAdmissionHostedHttpTests.AdmissionHost;

namespace Coglatas.Tests.Aq;

[Trait("Feature", "AQ")]
[Trait("Category", "PostgreSQLIntegration")]
public sealed partial class FeedbackExportWorkExecutorPostgreSqlTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 1, 12, 0, 0, TimeSpan.Zero);
    private static readonly TimeSpan Lease = TimeSpan.FromMinutes(2);

    [PostgreSqlFact]
    public Task ExplicitQueueAndTwoWorkersCommitOneCompletePackageAndRestoreIt() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var input = await SeedAsync(database, host, project, activity);
            var key = Key(input);
            var clock = new TestClock();
            var storage = new FeedbackExportArtifactStorageTests.TestStorage();
            await using var firstDb = CreateTenantContext(database, key.TenantId);
            await using var secondDb = CreateTenantContext(database, key.TenantId);
            var first = CreateExecutor(firstDb, new SyntheticSource(input), storage, clock);
            var second = CreateExecutor(secondDb, new SyntheticSource(input), storage, clock);
            var store = new EfFeedbackExportExecutionStore(firstDb, clock);
            var pending = new EfFeedbackExportPendingWork(firstDb, clock);

            Assert.Equal(FeedbackExportAttemptOutcome.NoEligibleWork, await first.RunOnceAsync(key, Lease, 3, CancellationToken.None));
            Assert.Null(await store.ReadAsync(key, CancellationToken.None));
            Assert.Empty(await pending.ListAsync(key.TenantId, key.RequesterId, 3, 10, CancellationToken.None));
            Assert.True(await first.TryQueueAuthorizedAsync(key, CancellationToken.None));
            Assert.False(await second.TryQueueAuthorizedAsync(key, CancellationToken.None));
            Assert.Equal(key, Assert.Single(await pending.ListAsync(key.TenantId, key.RequesterId, 3, 10, CancellationToken.None)));

            var outcomes = await Task.WhenAll(first.RunOnceAsync(key, Lease, 3, CancellationToken.None),
                second.RunOnceAsync(key, Lease, 3, CancellationToken.None));
            Assert.Single(outcomes, item => item == FeedbackExportAttemptOutcome.Ready);
            Assert.All(outcomes, item => Assert.Contains(item, new[] { FeedbackExportAttemptOutcome.Ready,
                FeedbackExportAttemptOutcome.Contended, FeedbackExportAttemptOutcome.NoEligibleWork }));
            Assert.Equal(4, storage.Saves);
            Assert.Equal(4, storage.Files.Count);
            Assert.Equal(0, storage.Deletes);

            await using var restartedDb = CreateTenantContext(database, key.TenantId);
            var restarted = new EfFeedbackExportExecutionStore(restartedDb, clock);
            var ready = Assert.IsType<SurveyFeedbackExportExecution>(await restarted.ReadAsync(key, CancellationToken.None));
            Assert.Equal(SurveyFeedbackExportExecutionState.Ready, ready.State);
            Assert.Equal(1, ready.AttemptCount);
            Assert.Equal(4, ready.Artifacts.Count);
            Assert.NotNull(ready.CompletedClaimToken);
            Assert.Null(ready.ClaimToken);
            Assert.All(ready.Artifacts, item => Assert.Equal(ready.CompletedClaimToken, item.ClaimToken));
            var stored = await new EfFeedbackExportReservationStore(restartedDb, clock)
                .ReadAsync(key, ready.CompletedClaimToken!.Value, CancellationToken.None);
            Assert.Equal(ready.Artifacts.ToArray(), stored.ToArray());
            Assert.Empty(await pending.ListAsync(key.TenantId, key.RequesterId, 3, 10, CancellationToken.None));
            Assert.Equal(FeedbackExportAttemptOutcome.NoEligibleWork, await first.RunOnceAsync(key, Lease, 3, CancellationToken.None));
            Assert.Equal(4, storage.Saves);

            // Internal storage readback, not grant-backed HTTP delivery.
            var reader = new FeedbackExportArtifactStorage(storage, clock);
            var selection = new FeedbackCsvRequest(input.Request.Mode, JsonSerializer.Deserialize<string[]>(input.Request.ColumnsJson));
            foreach (var format in Enum.GetValues<SurveyFeedbackExportArtifactFormat>())
            {
                var bytes = await reader.ReadReadyAsync(ready, format, CancellationToken.None);
                var canonical = FeedbackCsvFormatter.Format(selection, input.Snapshot, new CanonicalRedactionService(), input.Context,
                    (FeedbackExportFormat)(int)format);
                Assert.True(bytes.IsSuccess);
                Assert.True(canonical.IsSuccess);
                Assert.Equal(canonical.Value!.Content, bytes.Value);
            }
            await using var platform = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            Assert.Equal(0, await platform.Set<SurveyFeedbackExportGrant>().CountAsync(row => row.ExportRequestId == key.ExportRequestId));
        });

    [PostgreSqlFact]
    public Task WorkerWithStaleClaimVersionStopsBeforeStoringArtifacts() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var input = await SeedAsync(database, host, project, activity);
            var key = Key(input);
            var clock = new TestClock();
            var winnerStorage = new FeedbackExportArtifactStorageTests.TestStorage();
            var loserStorage = new FeedbackExportArtifactStorageTests.TestStorage();
            await using var winnerDb = CreateTenantContext(database, key.TenantId);
            var winner = CreateExecutor(winnerDb, new SyntheticSource(input), winnerStorage, clock);
            Assert.True(await winner.TryQueueAuthorizedAsync(key, CancellationToken.None));

            // Run the other worker after the contender reads Queued and before it writes its claim.
            using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(20));
            var claimBoundary = new ClaimTransactionBoundary(async token =>
                Assert.Equal(FeedbackExportAttemptOutcome.Ready, await winner.RunOnceAsync(key, Lease, 3, token)));
            await using var loserDb = CreateTenantContext(database, key.TenantId, claimBoundary);
            var loser = CreateExecutor(loserDb, new SyntheticSource(input), loserStorage, clock);

            Assert.Equal(FeedbackExportAttemptOutcome.Contended, await loser.RunOnceAsync(key, Lease, 3, deadline.Token));
            Assert.Equal(1, claimBoundary.Calls);
            Assert.Equal(0, loserStorage.Saves);
            Assert.Empty(loserStorage.Files);
            Assert.Equal(4, winnerStorage.Saves);

            await using var readDb = CreateTenantContext(database, key.TenantId);
            var stored = Assert.IsType<SurveyFeedbackExportExecution>(
                await new EfFeedbackExportExecutionStore(readDb, clock).ReadAsync(key, deadline.Token));
            Assert.Equal(SurveyFeedbackExportExecutionState.Ready, stored.State);
            Assert.Equal(1, stored.AttemptCount);
            Assert.Equal(4, stored.Artifacts.Count);
        });

    [PostgreSqlFact]
    public Task AuthorityLossBeforeStorageAndBeforeCompletionNeverPublishesReady() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            foreach (var beforeWrite in new[] { true, false })
            {
                var input = await SeedAsync(database, host, project, activity);
                var key = Key(input);
                var clock = new TestClock();
                var storage = new FeedbackExportArtifactStorageTests.TestStorage();
                var source = new SyntheticSource(input);
                await using var db = CreateTenantContext(database, key.TenantId);
                var executor = CreateExecutor(db, source, storage, clock);
                Assert.True(await executor.TryQueueAuthorizedAsync(key, CancellationToken.None));
                source.Reads = 0;
                // The third read precedes storage, the fourth follows readback.
                source.Allow = () => beforeWrite ? source.Reads < 3 : storage.Saves < 4;
                Assert.Equal(FeedbackExportAttemptOutcome.Unavailable, await executor.RunOnceAsync(key, Lease, 3, CancellationToken.None));
                var execution = Assert.IsType<SurveyFeedbackExportExecution>(await new EfFeedbackExportExecutionStore(db, clock)
                    .ReadAsync(key, CancellationToken.None));
                Assert.Equal(SurveyFeedbackExportExecutionState.Building, execution.State);
                Assert.Null(execution.CompletedClaimToken);
                Assert.Empty(execution.Artifacts);
                Assert.Equal(beforeWrite ? 0 : 4, storage.Saves);
                Assert.Equal(0, storage.Deletes);
                var reserved = await new EfFeedbackExportReservationStore(db, clock)
                    .ReadAsync(key, execution.ClaimToken!.Value, CancellationToken.None);
                Assert.Equal(4, reserved.Count);
            }
        });

    [PostgreSqlFact]
    public Task InterruptedStorageLeavesReservationsAndExpiredClaimRecoversWithNewIdentities() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var input = await SeedAsync(database, host, project, activity);
            var key = Key(input);
            var clock = new TestClock();
            var storage = new FeedbackExportArtifactStorageTests.TestStorage();
            await using var db = CreateTenantContext(database, key.TenantId);
            var executor = CreateExecutor(db, new SyntheticSource(input), storage, clock);
            Assert.True(await executor.TryQueueAuthorizedAsync(key, CancellationToken.None));
            using var interrupted = new CancellationTokenSource();
            storage.AfterSave = interrupted.Cancel;
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => executor.RunOnceAsync(key, Lease, 3, interrupted.Token));
            storage.AfterSave = null;
            var store = new EfFeedbackExportExecutionStore(db, clock);
            var lost = Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(key, CancellationToken.None));
            Assert.Equal(SurveyFeedbackExportExecutionState.Building, lost.State);
            Assert.Null(lost.CompletedClaimToken);
            Assert.Equal(1, storage.Saves);
            Assert.Equal(0, storage.Deletes);
            var oldClaim = lost.ClaimToken!.Value;
            var oldReservations = await new EfFeedbackExportReservationStore(db, clock)
                .ReadAsync(key, oldClaim, CancellationToken.None);
            Assert.Equal(4, oldReservations.Count);
            Assert.Equal(FeedbackExportAttemptOutcome.NoEligibleWork, await executor.RunOnceAsync(key, Lease, 3, CancellationToken.None));

            clock.UtcNow = lost.ClaimExpiresAtUtc!.Value;
            await using var restartedDb = CreateTenantContext(database, key.TenantId);
            var restarted = CreateExecutor(restartedDb, new SyntheticSource(input), storage, clock);
            Assert.Equal(FeedbackExportAttemptOutcome.AttemptLimitReached,
                await restarted.RunOnceAsync(key, Lease, 1, CancellationToken.None));
            Assert.Equal(1, storage.Saves);
            Assert.Equal(FeedbackExportAttemptOutcome.Ready, await restarted.RunOnceAsync(key, Lease, 3, CancellationToken.None));
            var ready = Assert.IsType<SurveyFeedbackExportExecution>(await new EfFeedbackExportExecutionStore(restartedDb, clock)
                .ReadAsync(key, CancellationToken.None));
            Assert.Equal(2, ready.AttemptCount);
            Assert.NotEqual(oldClaim, ready.CompletedClaimToken);
            Assert.Empty(ready.Artifacts.Select(item => item.ArtifactId).Intersect(oldReservations.Select(item => item.ArtifactId)));
            Assert.Equal(oldReservations.ToArray(), (await new EfFeedbackExportReservationStore(restartedDb, clock)
                .ReadAsync(key, oldClaim, CancellationToken.None)).ToArray());
            Assert.Equal(5, storage.Saves);
            Assert.Equal(5, storage.Files.Count);
            Assert.Equal(0, storage.Deletes);
        });

    [PostgreSqlFact]
    public Task KnownStorageFailuresRetryOnlyWithinSuppliedAttemptLimit() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var input = await SeedAsync(database, host, project, activity);
            var key = Key(input);
            var clock = new TestClock();
            var storage = new FeedbackExportArtifactStorageTests.TestStorage { FailSaveNumber = 1 };
            await using var db = CreateTenantContext(database, key.TenantId);
            var executor = CreateExecutor(db, new SyntheticSource(input), storage, clock);
            var store = new EfFeedbackExportExecutionStore(db, clock);
            Assert.True(await executor.TryQueueAuthorizedAsync(key, CancellationToken.None));
            Assert.Equal(FeedbackExportAttemptOutcome.RetryQueued, await executor.RunOnceAsync(key, Lease, 2, CancellationToken.None));
            var queued = Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(key, CancellationToken.None));
            Assert.Equal(SurveyFeedbackExportExecutionState.Queued, queued.State);
            Assert.Equal(1, queued.AttemptCount);
            storage.FailSaveNumber = 2;
            Assert.Equal(FeedbackExportAttemptOutcome.Failed, await executor.RunOnceAsync(key, Lease, 2, CancellationToken.None));
            var failed = Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(key, CancellationToken.None));
            Assert.Equal(SurveyFeedbackExportExecutionState.Failed, failed.State);
            Assert.Equal(2, failed.AttemptCount);
            Assert.Equal(FeedbackExportAttemptOutcome.NoEligibleWork, await executor.RunOnceAsync(key, Lease, 2, CancellationToken.None));
            Assert.Equal(2, storage.Saves);
            Assert.Equal(0, storage.Deletes);
            await using var platform = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var reservations = await platform.Set<SurveyFeedbackExportArtifactReservation>()
                .Where(item => item.ExportRequestId == key.ExportRequestId).ToArrayAsync();
            Assert.Equal(8, reservations.Length);
            Assert.Equal(2, reservations.Select(item => item.ClaimToken).Distinct().Count());
        });

    [PostgreSqlFact]
    public Task PendingLookupIsBoundedAndExcludesLegacyActiveExpiredAndExhaustedRequests() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var legacy = Key(await SeedAsync(database, host, project, activity));
            var queued = Key(await SeedAsync(database, host, project, activity));
            var building = Key(await SeedAsync(database, host, project, activity));
            var expired = Key(await SeedAsync(database, host, project, activity, expiry: Now.AddMinutes(1)));
            var clock = new TestClock();
            await using var db = CreateTenantContext(database, queued.TenantId);
            var store = new EfFeedbackExportExecutionStore(db, clock);
            IFeedbackExportPendingWork selector = new EfFeedbackExportPendingWork(db, clock);
            Assert.NotNull(await store.TryQueueAsync(queued, CancellationToken.None));
            var second = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryQueueAsync(building, CancellationToken.None));
            var claim = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryClaimAsync(building, second.VersionNo, Lease, CancellationToken.None));
            Assert.NotNull(await store.TryQueueAsync(expired, CancellationToken.None));
            Assert.DoesNotContain(legacy, await selector.ListAsync(queued.TenantId, queued.RequesterId, 2, 10, CancellationToken.None));
            clock.UtcNow = Now.AddMinutes(1);
            Assert.Equal(queued, Assert.Single(await selector.ListAsync(queued.TenantId, queued.RequesterId, 2, 10, CancellationToken.None)));
            clock.UtcNow = claim.ClaimExpiresAtUtc!.Value;
            Assert.Equal(new[] { queued, building }.OrderBy(key => key.ExportRequestId),
                (await selector.ListAsync(queued.TenantId, queued.RequesterId, 2, 10, CancellationToken.None)).OrderBy(key => key.ExportRequestId));
            Assert.Equal(queued, Assert.Single(await selector.ListAsync(queued.TenantId, queued.RequesterId, 1, 10, CancellationToken.None)));
            Assert.Single(await selector.ListAsync(queued.TenantId, queued.RequesterId, 2, 1, CancellationToken.None));
            Assert.Empty(await selector.ListAsync(queued.TenantId, Guid.NewGuid(), 2, 10, CancellationToken.None));
            Assert.Empty(await selector.ListAsync(Guid.NewGuid(), queued.RequesterId, 2, 10, CancellationToken.None));
            await using var platform = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            Assert.Empty(await new EfFeedbackExportPendingWork(platform, clock).ListAsync(queued.TenantId, queued.RequesterId, 2, 10, CancellationToken.None));
            await Assert.ThrowsAsync<ArgumentOutOfRangeException>(() => selector.ListAsync(queued.TenantId, queued.RequesterId, 2, 101, CancellationToken.None));

            var blocked = new SyntheticSource(await SeedAsync(database, host, project, activity)) { Allow = () => false };
            var blockedKey = Key(blocked.Input);
            var executor = CreateExecutor(db, blocked, new FeedbackExportArtifactStorageTests.TestStorage(), clock);
            Assert.False(await executor.TryQueueAuthorizedAsync(blockedKey, CancellationToken.None));
            Assert.Null(await store.ReadAsync(blockedKey, CancellationToken.None));
        });

    private static FeedbackExportWorkExecutor CreateExecutor(AppDbContext db, SyntheticSource source,
        FeedbackExportArtifactStorageTests.TestStorage storage, IClock clock) =>
        new(source, new EfFeedbackExportExecutionStore(db, clock), new EfFeedbackExportReservationStore(db, clock),
            new FeedbackExportArtifactRenderer(new CanonicalRedactionService(), clock),
            new FeedbackExportArtifactStorage(storage, clock), clock);

    private static FeedbackExportExecutionKey Key(FeedbackExportWorkInput input) =>
        new(input.Request.TenantId, input.Request.RequesterId, input.Request.Id);

    private static async Task<FeedbackExportWorkInput> SeedAsync(string database, AdmissionHost host, Project project,
        ActivityEvent activity, DateTimeOffset? expiry = null)
    {
        await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
        var title = "Synthetic export worker " + Guid.NewGuid().ToString("N");
        var presentation = Presentation.Create(activity, title, null, activity.StartsAt, activity.EndsAt);
        db.Add(presentation);
        await db.SaveChangesAsync();
        var scope = new PresentationFeedbackScope(host.Tenant.Id, presentation.Id, activity.Id, project.Id, project.WorkspaceId,
            title, activity.StartsAt, activity.EndsAt, null, false);
        var submission = new FeedbackCsvSubmission(Guid.NewGuid(), Now, 1);
        var snapshot = new FeedbackCsvSnapshot(1, 1, 1, [], [submission],
            [new FeedbackCsvAnswer(Guid.NewGuid(), submission.Id, Guid.NewGuid(), "comment", "Comment", SurveyFieldType.Text,
                "[]", "\"synthetic visible feedback\"", 1, false)]);
        var context = new AuthorizationContext(host.Actor.Id, host.Tenant.Id, "SurveyFeedback", RedactionPurpose.ExportBuild,
            presentation.Id.ToString("N"), RedactionAuthorizationState.Allowed, FieldAccessPolicySnapshot.ThroughConfidential);
        var selection = new FeedbackCsvRequest("detail", ["questionLabel", "answerValue"]);
        var baseline = FeedbackCsvFormatter.Format(selection, snapshot, new CanonicalRedactionService(), context);
        Assert.True(baseline.IsSuccess);
        var request = SurveyFeedbackExportRequest.Prepare(Guid.NewGuid(), host.Tenant.Id, presentation.Id, host.Actor.Id,
            "detail", JsonSerializer.Serialize(selection.Columns), baseline.Value!.SourceDigest, Guid.NewGuid().ToString("N"),
            expiry ?? Now.AddMinutes(30));
        db.Add(request);
        await db.SaveChangesAsync();
        return new FeedbackExportWorkInput(request, scope, snapshot, context);
    }

    private static AppDbContext CreateTenantContext(string database, Guid tenantId, params IInterceptor[] interceptors)
    {
        var current = new CurrentTenantService();
        current.SetTenant(tenantId, "synthetic-export-worker");
        return new AppDbContext(new DbContextOptionsBuilder<AppDbContext>().UseNpgsql(database).AddInterceptors(interceptors).Options, current);
    }

    private sealed class ClaimTransactionBoundary(Func<CancellationToken, Task> releaseWinner) : DbTransactionInterceptor
    {
        public int Calls { get; private set; }

        public override async ValueTask<InterceptionResult<DbTransaction>> TransactionStartingAsync(
            DbConnection connection, TransactionStartingEventData eventData, InterceptionResult<DbTransaction> result,
            CancellationToken cancellationToken = default)
        {
            Calls++;
            await releaseWinner(cancellationToken);
            return result;
        }
    }

    private sealed class TestClock : IClock
    {
        public DateTimeOffset UtcNow { get; set; } = Now;
    }

    // Synthetic authority/projection; separate lifecycle tests exercise the
    // real adapter through the existing session and capability checks.
    private sealed class SyntheticSource(FeedbackExportWorkInput input) : IFeedbackExportWorkSource
    {
        public FeedbackExportWorkInput Input { get; } = input;
        public Func<bool> Allow { get; set; } = () => true;
        public int Reads { get; set; }

        public Task<Result<FeedbackExportWorkInput>> ReadAsync(FeedbackExportExecutionKey key, CancellationToken token)
        {
            token.ThrowIfCancellationRequested();
            Reads++;
            return Task.FromResult(Key(Input) == key && Allow()
                ? Result<FeedbackExportWorkInput>.Success(Input)
                : Result<FeedbackExportWorkInput>.Failure(new ApplicationErrorDetail("CapabilityDenied", "Synthetic denial.")));
        }
    }
}
