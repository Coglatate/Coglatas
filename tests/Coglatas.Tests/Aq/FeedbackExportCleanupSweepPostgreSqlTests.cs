using Coglatas.Application.Common;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Infrastructure.Persistence.SurveyFeedback;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Tests.Aq;

public sealed partial class FeedbackExportExecutionStorePostgreSqlTests
{
    [PostgreSqlFact]
    public Task CleanupSweepPagesRetiredClaimsAndReplaysFailuresWithoutTouchingLiveClaims() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, _, activity) =>
        {
            var firstKey = await SeedAsync(database, host, activity, Now.AddMinutes(10));
            var secondKey = await SeedAsync(database, host, activity, Now.AddMinutes(10));
            var activeKey = await SeedAsync(database, host, activity, Now.AddMinutes(10));
            var readyKey = await SeedAsync(database, host, activity, Now.AddMinutes(10));
            var legacyKey = await SeedAsync(database, host, activity, Now.AddMinutes(10));
            var clock = new TestClock();
            var token = CancellationToken.None;
            await using var writer = CreateTenantContext(database, firstKey.TenantId);
            var store = new EfFeedbackExportExecutionStore(writer, clock);
            var first = await PrepareCompletionAsync(writer, firstKey, clock);
            var second = await PrepareCompletionAsync(writer, secondKey, clock);
            var active = await PrepareCompletionAsync(writer, activeKey, clock, TimeSpan.FromMinutes(1));
            var preparedReady = await PrepareCompletionAsync(writer, readyKey, clock);
            var ready = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryCompleteAsync(
                readyKey, preparedReady.Reserved.ExecutionVersionNo, preparedReady.Verified.ClaimToken,
                preparedReady.Verified, token));
            var cancelledFirst = Assert.IsType<SurveyFeedbackExportExecution>(
                await store.TryCancelAsync(firstKey, first.Reserved.ExecutionVersionNo, token));
            var cancelledSecond = Assert.IsType<SurveyFeedbackExportExecution>(
                await store.TryCancelAsync(secondKey, second.Reserved.ExecutionVersionNo, token));

            // Expiry of a lease is not retirement. Only the two cancelled
            // claims qualify; the Ready claim is protected independently.
            clock.UtcNow = Now.AddMinutes(1);
            var expected = new[]
            {
                new FeedbackExportRetiredClaim(firstKey, first.Verified.ClaimToken),
                new FeedbackExportRetiredClaim(secondKey, second.Verified.ClaimToken)
            }.OrderBy(candidate => candidate.Key.ExportRequestId).ThenBy(candidate => candidate.ClaimToken).ToArray();
            var storage = new SweepRecordingStorage { FailingClaim = expected[0] };
            var tenant = firstKey.TenantId;
            var requester = firstKey.RequesterId;
            await using var maintenance = CreateTenantContext(database, tenant);
            var sweep = new FeedbackExportCleanupSweep(new EfFeedbackExportRetiredClaims(maintenance),
                new FeedbackExportClaimCleanup(new EfFeedbackExportCleanupInventory(maintenance, clock), storage));

            Assert.Equal(new FeedbackExportCleanupSweepResult(1, 0, 1, expected[0]),
                await sweep.ReconcilePageAsync(tenant, requester, null, 1, token));
            Assert.Equal(new FeedbackExportCleanupSweepResult(1, 1, 0, expected[1]),
                await sweep.ReconcilePageAsync(tenant, requester, expected[0], 1, token));
            Assert.Equal(default, await sweep.ReconcilePageAsync(tenant, requester, expected[1], 1, token));
            Assert.Equal(expected, storage.Calls.ToArray());

            // Restart with a fresh scope and no cursor. Retained reservations
            // make both the reported failure and successful cleanup replayable.
            storage.FailingClaim = null;
            await using var restarted = CreateTenantContext(database, tenant);
            var resumed = new FeedbackExportCleanupSweep(new EfFeedbackExportRetiredClaims(restarted),
                new FeedbackExportClaimCleanup(new EfFeedbackExportCleanupInventory(restarted, clock), storage));
            Assert.Equal(new FeedbackExportCleanupSweepResult(2, 2, 0, null),
                await resumed.ReconcilePageAsync(tenant, requester, null, 100, token));
            Assert.Equal(expected.Concat(expected).ToArray(), storage.Calls.ToArray());
            Assert.Equal(default, await resumed.ReconcilePageAsync(tenant, Guid.NewGuid(), null, 100, token));
            Assert.Equal(default, await resumed.ReconcilePageAsync(Guid.NewGuid(), requester, null, 100, token));
            Assert.Equal(4, storage.Calls.Count);

            Assert.Equal(cancelledFirst.VersionNo, Assert.IsType<SurveyFeedbackExportExecution>(
                await store.ReadAsync(firstKey, token)).VersionNo);
            Assert.Equal(cancelledSecond.VersionNo, Assert.IsType<SurveyFeedbackExportExecution>(
                await store.ReadAsync(secondKey, token)).VersionNo);
            Assert.Equal(active.Reserved.ExecutionVersionNo, Assert.IsType<SurveyFeedbackExportExecution>(
                await store.ReadAsync(activeKey, token)).VersionNo);
            Assert.Equal(ready.VersionNo, Assert.IsType<SurveyFeedbackExportExecution>(
                await store.ReadAsync(readyKey, token)).VersionNo);
            Assert.Null(await store.ReadAsync(legacyKey, token));
            Assert.Equal(16, await restarted.Set<SurveyFeedbackExportArtifactReservation>().CountAsync(token));
        });

    private sealed class SweepRecordingStorage : IFeedbackExportClaimStorage
    {
        public FeedbackExportRetiredClaim? FailingClaim { get; set; }
        public List<FeedbackExportRetiredClaim> Calls { get; } = [];

        public Task<Result> SealAndDeleteAsync(FeedbackExportExecutionKey key, Guid claimToken,
            IReadOnlyList<SurveyFeedbackExportArtifactManifest> artifacts, CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Assert.Equal(4, artifacts.Count);
            Assert.All(artifacts, item =>
            {
                Assert.Equal(key.TenantId, item.TenantId);
                Assert.Equal(key.ExportRequestId, item.ExportRequestId);
                Assert.Equal(claimToken, item.ClaimToken);
            });
            var candidate = new FeedbackExportRetiredClaim(key, claimToken);
            Calls.Add(candidate);
            return Task.FromResult(candidate == FailingClaim ? Result.Failure("Synthetic storage failure.") : Result.Success());
        }
    }
}
