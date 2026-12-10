using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Infrastructure.Persistence.SurveyFeedback;
using Coglatas.Tests.PostgreSql;

namespace Coglatas.Tests.Aq;

public sealed partial class FeedbackExportExecutionStorePostgreSqlTests
{
    [PostgreSqlFact]
    public Task CleanupInventoryRequiresActualClaimRetirementAndRetainsReservations() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, _, activity) =>
        {
            var key = await SeedAsync(database, host, activity, Now.AddMinutes(10));
            var clock = new TestClock();
            await using var db = CreateTenantContext(database, key.TenantId);
            var store = new EfFeedbackExportExecutionStore(db, clock);
            var prepared = await PrepareCompletionAsync(db, key, clock, TimeSpan.FromMinutes(1));
            var claimToken = prepared.Verified.ClaimToken;
            var inventory = new EfFeedbackExportCleanupInventory(db, clock);
            var token = CancellationToken.None;

            Assert.Empty(await inventory.ReadRetiredClaimAsync(key, claimToken, token));
            clock.UtcNow = Now.AddMinutes(1);
            Assert.Empty(await inventory.ReadRetiredClaimAsync(key, claimToken, token));

            var recovered = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryClaimAsync(
                key, prepared.Reserved.ExecutionVersionNo, TimeSpan.FromMinutes(1), token));
            var expected = prepared.Reserved.Artifacts.ToArray();
            Assert.Equal(expected, (await inventory.ReadRetiredClaimAsync(key, claimToken, token)).ToArray());
            Assert.Empty(await inventory.ReadRetiredClaimAsync(
                key with { RequesterId = Guid.NewGuid() }, claimToken, token));
            Assert.Empty(await inventory.ReadRetiredClaimAsync(
                key with { TenantId = Guid.NewGuid() }, claimToken, token));
            Assert.Empty(await inventory.ReadRetiredClaimAsync(key, recovered.ClaimToken!.Value, token));
            Assert.Null(await store.TryCompleteAsync(
                key, recovered.VersionNo, claimToken, prepared.Verified, token));
            var recoveredClaim = recovered.ClaimToken!.Value;
            var storage = new FeedbackExportArtifactStorage(new CompletionStorage(), clock);
            var batch = CompletionBatch(recovered);
            var reserved = Assert.IsType<FeedbackExportReservationReceipt>(await new EfFeedbackExportReservationStore(db, clock)
                .TryReserveAsync(key, recovered.VersionNo, recoveredClaim, storage.Reserve(recovered, batch).Value!, token));
            var verified = (await storage.StageAsync(recovered, batch, reserved.Artifacts, token)).Value!;
            var cancelled = Assert.IsType<SurveyFeedbackExportExecution>(
                await store.TryCancelAsync(key, reserved.ExecutionVersionNo, token));
            Assert.Null(await store.TryCompleteAsync(key, cancelled.VersionNo, recoveredClaim, verified, token));
            Assert.Equal(reserved.Artifacts.ToArray(),
                (await inventory.ReadRetiredClaimAsync(key, recoveredClaim, token)).ToArray());
            Assert.Equal(expected, (await inventory.ReadRetiredClaimAsync(key, claimToken, token)).ToArray());
        });

    [PostgreSqlFact]
    public Task CleanupInventoryPreservesReadyUntilPersistedTerminalTransition() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, _, activity) =>
        {
            var key = await SeedAsync(database, host, activity, Now.AddMinutes(10));
            var clock = new TestClock();
            await using var db = CreateTenantContext(database, key.TenantId);
            var store = new EfFeedbackExportExecutionStore(db, clock);
            var prepared = await PrepareCompletionAsync(db, key, clock);
            var claimToken = prepared.Verified.ClaimToken;
            var inventory = new EfFeedbackExportCleanupInventory(db, clock);
            var token = CancellationToken.None;
            var ready = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryCompleteAsync(
                key, prepared.Reserved.ExecutionVersionNo, claimToken, prepared.Verified, token));

            Assert.Empty(await inventory.ReadRetiredClaimAsync(key, claimToken, token));
            clock.UtcNow = ready.ExpiresAtUtc;
            Assert.Empty(await inventory.ReadRetiredClaimAsync(key, claimToken, token));
            var expired = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryExpireAsync(
                key, ready.VersionNo, token));
            Assert.Equal(ready.Artifacts.ToArray(),
                (await inventory.ReadRetiredClaimAsync(key, claimToken, token)).ToArray());
            Assert.Equal(ready.Artifacts.ToArray(), expired.Artifacts.ToArray());
            Assert.Equal(claimToken, expired.CompletedClaimToken);
        });
}
