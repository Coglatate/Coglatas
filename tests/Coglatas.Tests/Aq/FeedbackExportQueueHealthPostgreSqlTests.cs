using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Infrastructure.Persistence.SurveyFeedback;
using Coglatas.Tests.PostgreSql;

namespace Coglatas.Tests.Aq;

public sealed partial class FeedbackExportExecutionStorePostgreSqlTests
{
    [PostgreSqlFact]
    public Task QueueHealthPartitionsScopedCheckpointsAndMatchesMaintenanceEligibility() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, _, activity) =>
        {
            var queuedKey = await SeedAsync(database, host, activity, Now.AddMinutes(10));
            var recoveryKey = await SeedAsync(database, host, activity, Now.AddMinutes(10));
            var exhaustedKey = await SeedAsync(database, host, activity, Now.AddMinutes(10));
            var liveKey = await SeedAsync(database, host, activity, Now.AddMinutes(10));
            var readyKey = await SeedAsync(database, host, activity, Now.AddMinutes(10));
            var expiringReadyKey = await SeedAsync(database, host, activity, Now.AddMinutes(2));
            var expiringBuildingKey = await SeedAsync(database, host, activity, Now.AddMinutes(2));
            var cancelledKey = await SeedAsync(database, host, activity, Now.AddMinutes(10));
            var futureKey = await SeedAsync(database, host, activity, Now.AddMinutes(10));
            var legacyKey = await SeedAsync(database, host, activity, Now.AddMinutes(10));
            var clock = new TestClock();
            var token = CancellationToken.None;
            await using var writer = CreateTenantContext(database, queuedKey.TenantId);
            await using var reader = CreateTenantContext(database, queuedKey.TenantId);
            var store = new EfFeedbackExportExecutionStore(writer, clock);
            var health = new EfFeedbackExportQueueHealth(reader, clock);
            var tenant = queuedKey.TenantId;
            var requester = queuedKey.RequesterId;
            Task<FeedbackExportQueueHealth> ReadAsync(int attempts = 2) =>
                health.ReadAsync(tenant, requester, attempts, token);

            Assert.Equal(default, await ReadAsync());
            Assert.NotNull(await store.TryQueueAsync(queuedKey, token));

            async Task<SurveyFeedbackExportExecution> ClaimAsync(FeedbackExportExecutionKey key, int leaseMinutes)
            {
                var queued = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryQueueAsync(key, token));
                return Assert.IsType<SurveyFeedbackExportExecution>(await store.TryClaimAsync(
                    key, queued.VersionNo, TimeSpan.FromMinutes(leaseMinutes), token));
            }

            var recovery = await ClaimAsync(recoveryKey, 2);
            var first = await ClaimAsync(exhaustedKey, 1);
            var released = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryReleaseAsync(
                exhaustedKey, first.VersionNo, first.ClaimToken!.Value, token));
            var second = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryClaimAsync(
                exhaustedKey, released.VersionNo, TimeSpan.FromMinutes(1), token));
            Assert.NotNull(await store.TryReleaseAsync(exhaustedKey, second.VersionNo, second.ClaimToken!.Value, token));
            var live = await ClaimAsync(liveKey, 5);
            var expiring = await ClaimAsync(expiringBuildingKey, 2);
            var cancelled = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryQueueAsync(cancelledKey, token));
            Assert.NotNull(await store.TryCancelAsync(cancelledKey, cancelled.VersionNo, token));

            foreach (var key in new[] { readyKey, expiringReadyKey })
            {
                var prepared = await PrepareCompletionAsync(writer, key, clock);
                Assert.NotNull(await store.TryCompleteAsync(key, prepared.Reserved.ExecutionVersionNo,
                    prepared.Verified.ClaimToken, prepared.Verified, token));
            }

            clock.UtcNow = Now.AddMinutes(3);
            Assert.NotNull(await store.TryQueueAsync(futureKey, token));
            clock.UtcNow = Now.AddMinutes(2);

            Assert.Equal(new FeedbackExportQueueHealth(9, 1, 1, 1, 1, 2, 1, 1, 1), await ReadAsync());
            Assert.Equal(new FeedbackExportQueueHealth(9, 1, 0, 1, 1, 2, 2, 1, 1), await ReadAsync(1));
            var candidates = await new EfFeedbackExportPendingWork(reader, clock).ListAsync(tenant, requester, 2, 100, token);
            Assert.Equal(2, candidates.Count);
            Assert.Contains(queuedKey, candidates);
            Assert.Contains(recoveryKey, candidates);

            // Observation alone does not renew, expire, enroll or claim a request.
            Assert.Equal(recovery.VersionNo, Assert.IsType<SurveyFeedbackExportExecution>(
                await store.ReadAsync(recoveryKey, token)).VersionNo);
            Assert.Equal(live.VersionNo, Assert.IsType<SurveyFeedbackExportExecution>(
                await store.ReadAsync(liveKey, token)).VersionNo);
            Assert.Equal(expiring.VersionNo, Assert.IsType<SurveyFeedbackExportExecution>(
                await store.ReadAsync(expiringBuildingKey, token)).VersionNo);
            Assert.Null(await store.ReadAsync(legacyKey, token));
            Assert.Equal(default, await health.ReadAsync(tenant, Guid.NewGuid(), 2, token));
            Assert.Equal(default, await health.ReadAsync(Guid.NewGuid(), requester, 2, token));
            Assert.Equal(default, await health.ReadAsync(tenant, Guid.Empty, 2, token));
            await using var platform = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            Assert.Equal(default, await new EfFeedbackExportQueueHealth(platform, clock).ReadAsync(tenant, requester, 2, token));
            await Assert.ThrowsAsync<ArgumentOutOfRangeException>(() => ReadAsync(0));
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
                health.ReadAsync(tenant, requester, 2, new CancellationToken(true)));

            await using var maintenance = CreateTenantContext(database, tenant);
            var reconciled = await new EfFeedbackExportWorkReconciliation(maintenance, clock)
                .ReconcileAsync(tenant, requester, 2, 100, token);
            Assert.Equal(new FeedbackExportReconciliationResult(3, 2, 1), reconciled);
            Assert.Equal(new FeedbackExportQueueHealth(9, 1, 1, 1, 1, 0, 0, 1, 4), await ReadAsync());
        });
}
