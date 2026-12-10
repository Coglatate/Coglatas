using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Infrastructure.Persistence.SurveyFeedback;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace Coglatas.Tests.Aq;

public sealed partial class FeedbackExportExecutionStorePostgreSqlTests
{
    [PostgreSqlFact]
    public Task ReconciliationIsBoundedAndPreservesReservationsAndLiveLeases() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, _, activity) =>
        {
            var readyKey = await SeedAsync(database, host, activity, Now.AddMinutes(2));
            var legacy = await SeedAsync(database, host, activity, Now.AddMinutes(1));
            var abandonedKey = await SeedAsync(database, host, activity, Now.AddMinutes(10));
            var queuedKey = await SeedAsync(database, host, activity, Now.AddMinutes(10));
            var activeKey = await SeedAsync(database, host, activity, Now.AddMinutes(10));
            var clock = new TestClock();
            await using var writer = CreateTenantContext(database, readyKey.TenantId);
            var store = new EfFeedbackExportExecutionStore(writer, clock);
            var prepared = await PrepareCompletionAsync(writer, readyKey, clock);
            var ready = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryCompleteAsync(readyKey,
                prepared.Reserved.ExecutionVersionNo, prepared.Verified.ClaimToken, prepared.Verified, CancellationToken.None));
            var abandoned = await PrepareCompletionAsync(writer, abandonedKey, clock, TimeSpan.FromMinutes(2));
            var queued = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryQueueAsync(queuedKey, CancellationToken.None));
            var claimed = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryClaimAsync(
                queuedKey, queued.VersionNo, TimeSpan.FromMinutes(3), CancellationToken.None));
            var released = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryReleaseAsync(
                queuedKey, claimed.VersionNo, claimed.ClaimToken!.Value, CancellationToken.None));
            var activeQueued = Assert.IsType<SurveyFeedbackExportExecution>(
                await store.TryQueueAsync(activeKey, CancellationToken.None));
            var active = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryClaimAsync(
                activeKey, activeQueued.VersionNo, TimeSpan.FromMinutes(5), CancellationToken.None));

            await using var repairDb = CreateTenantContext(database, readyKey.TenantId);
            var repair = new EfFeedbackExportWorkReconciliation(repairDb, clock);
            clock.UtcNow = Now.AddMinutes(2);
            Assert.Equal(default, await repair.ReconcileAsync(Guid.NewGuid(), readyKey.RequesterId, 1, 10, CancellationToken.None));
            Assert.Equal(default, await repair.ReconcileAsync(readyKey.TenantId, Guid.NewGuid(), 1, 10, CancellationToken.None));
            Assert.Equal(new FeedbackExportReconciliationResult(1, 1, 0),
                await repair.ReconcileAsync(readyKey.TenantId, readyKey.RequesterId, 1, 1, CancellationToken.None));
            Assert.Equal(new FeedbackExportReconciliationResult(2, 0, 2),
                await repair.ReconcileAsync(readyKey.TenantId, readyKey.RequesterId, 1, 10, CancellationToken.None));
            Assert.Equal(default, await repair.ReconcileAsync(
                readyKey.TenantId, readyKey.RequesterId, 1, 10, CancellationToken.None));

            var expired = Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(readyKey, CancellationToken.None));
            Assert.Equal(SurveyFeedbackExportExecutionState.Expired, expired.State);
            Assert.Equal(ready.VersionNo + 1, expired.VersionNo);
            Assert.Equal(ready.CompletedClaimToken, expired.CompletedClaimToken);
            Assert.Equal(ready.CompletedAtUtc, expired.CompletedAtUtc);
            Assert.Equal(ready.Artifacts.ToArray(), expired.Artifacts.ToArray());
            Assert.True(await new EfFeedbackCsvRepository(writer).IsLegacyRequestAsync(
                legacy.TenantId, legacy.RequesterId, legacy.ExportRequestId, CancellationToken.None));

            var failed = Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(abandonedKey, CancellationToken.None));
            Assert.Equal(SurveyFeedbackExportExecutionState.Failed, failed.State);
            Assert.Equal(abandoned.Reserved.ExecutionVersionNo + 1, failed.VersionNo);
            Assert.Equal(abandoned.Claimed.AttemptCount, failed.AttemptCount);
            Assert.Null(failed.ClaimToken);
            Assert.Equal(abandoned.Reserved.Artifacts.ToArray(),
                (await new EfFeedbackExportReservationStore(writer, clock)
                    .ReadAsync(abandonedKey, abandoned.Verified.ClaimToken, CancellationToken.None)).ToArray());

            var queueFailed = Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(queuedKey, CancellationToken.None));
            Assert.Equal(SurveyFeedbackExportExecutionState.Failed, queueFailed.State);
            Assert.Equal(released.VersionNo + 1, queueFailed.VersionNo);
            var activeStill = Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(activeKey, CancellationToken.None));
            Assert.Equal(active.VersionNo, activeStill.VersionNo);
            Assert.True(activeStill.OwnsClaim(active.ClaimToken!.Value, clock.UtcNow));
        });

    [PostgreSqlFact]
    public Task ReconciliationCannotOverwriteAReplacementClaimAfterLockWait() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, _, activity) =>
        {
            var key = await SeedAsync(database, host, activity, Now.AddMinutes(10));
            var clock = new TestClock();
            await using var writer = CreateTenantContext(database, key.TenantId);
            var store = new EfFeedbackExportExecutionStore(writer, clock);
            var queued = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryQueueAsync(key, CancellationToken.None));
            var claimed = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryClaimAsync(
                key, queued.VersionNo, TimeSpan.FromMinutes(2), CancellationToken.None));
            clock.UtcNow = claimed.ClaimExpiresAtUtc!.Value;

            await using var repairDb = CreateTenantContext(database, key.TenantId);
            var repair = new EfFeedbackExportWorkReconciliation(repairDb, clock);
            await using var held = await writer.Database.BeginTransactionAsync();
            var blocker = Assert.IsType<NpgsqlConnection>(writer.Database.GetDbConnection());
            var recovered = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryClaimAsync(
                key, claimed.VersionNo, TimeSpan.FromMinutes(2), CancellationToken.None));
            var reconciliation = repair.ReconcileAsync(key.TenantId, key.RequesterId, 1, 10, CancellationToken.None);
            var observed = await AqPublicSurveyHostedPostgreSqlTests.ObservePostgreSqlWaitersAsync(
                database, blocker.ProcessID, reconciliation, minimumWaiters: 1);
            await held.CommitAsync();
            Assert.True(observed);
            Assert.Equal(new FeedbackExportReconciliationResult(1, 0, 0), await reconciliation);

            var persisted = Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(key, CancellationToken.None));
            Assert.Equal(recovered.VersionNo, persisted.VersionNo);
            Assert.True(persisted.OwnsClaim(recovered.ClaimToken!.Value, clock.UtcNow));
        });

    [PostgreSqlFact]
    public Task ReconciliationAppliesRequestExpiryInsteadOfFailureAfterWaitingOnLock() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, _, activity) =>
        {
            var key = await SeedAsync(database, host, activity, Now.AddMinutes(4));
            var clock = new TestClock();
            await using var db = CreateTenantContext(database, key.TenantId);
            var store = new EfFeedbackExportExecutionStore(db, clock);
            var queued = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryQueueAsync(key, CancellationToken.None));
            var claimed = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryClaimAsync(
                key, queued.VersionNo, TimeSpan.FromMinutes(2), CancellationToken.None));
            clock.UtcNow = claimed.ClaimExpiresAtUtc!.Value;

            await using var blockingConnection = new NpgsqlConnection(database);
            await blockingConnection.OpenAsync();
            await using var held = await blockingConnection.BeginTransactionAsync();
            await using var requestLock = new NpgsqlCommand("""
                SELECT "Id" FROM survey_feedback_export_requests WHERE "Id" = @request FOR UPDATE
                """, blockingConnection, held);
            requestLock.Parameters.AddWithValue("request", key.ExportRequestId);
            Assert.Equal(key.ExportRequestId, Assert.IsType<Guid>(await requestLock.ExecuteScalarAsync()));

            var repair = new EfFeedbackExportWorkReconciliation(db, clock);
            var reconciliation = repair.ReconcileAsync(key.TenantId, key.RequesterId, 1, 10, CancellationToken.None);
            var observed = await AqPublicSurveyHostedPostgreSqlTests.ObservePostgreSqlWaitersAsync(
                database, blockingConnection.ProcessID, reconciliation, minimumWaiters: 1);
            clock.UtcNow = claimed.ExpiresAtUtc;
            await held.CommitAsync();

            Assert.True(observed);
            Assert.Equal(new FeedbackExportReconciliationResult(1, 1, 0), await reconciliation);
            var persisted = Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(key, CancellationToken.None));
            Assert.Equal(SurveyFeedbackExportExecutionState.Expired, persisted.State);
            Assert.Equal(claimed.VersionNo + 1, persisted.VersionNo);
            Assert.Null(persisted.ClaimToken);
        });
}
