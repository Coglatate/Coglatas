using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Infrastructure.Files;
using Coglatas.Infrastructure.Persistence.SurveyFeedback;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace Coglatas.Tests.Aq;

public sealed partial class FeedbackExportExecutionStorePostgreSqlTests
{
    [PostgreSqlFact]
    public Task MaintenancePassCommitsTerminalTransitionsBeforeCleaningAndObservesRemainingWork() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, _, activity) =>
        {
            Assert.True(OperatingSystem.IsLinux() && Directory.Exists("/dev/shm"),
                "Native claim-storage qualification requires a Linux shared-memory mount.");
            var root = Directory.CreateDirectory(Path.Combine("/dev/shm", "aq-maintenance-pass-" + Guid.NewGuid().ToString("N")));
            try
            {
                var readyKey = await SeedAsync(database, host, activity, Now.AddMinutes(2));
                var exhaustedKey = await SeedAsync(database, host, activity, Now.AddMinutes(10));
                var liveKey = await SeedAsync(database, host, activity, Now.AddMinutes(10));
                var queuedKey = await SeedAsync(database, host, activity, Now.AddMinutes(10));
                var legacyKey = await SeedAsync(database, host, activity, Now.AddMinutes(1));
                var tenant = readyKey.TenantId;
                var requester = readyKey.RequesterId;
                var clock = new TestClock();
                var token = CancellationToken.None;
                var options = Options.Create(new FileStorageOptions { RootPath = root.FullName });
                var storage = new LocalFeedbackExportClaimStorage(options);
                await using var writer = CreateTenantContext(database, tenant);
                var store = new EfFeedbackExportExecutionStore(writer, clock);
                var prepared = await PrepareCompletionAsync(writer, readyKey, clock, files: storage);
                var ready = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryCompleteAsync(readyKey,
                    prepared.Reserved.ExecutionVersionNo, prepared.Verified.ClaimToken, prepared.Verified, token));
                var exhausted = await PrepareCompletionAsync(writer, exhaustedKey, clock, TimeSpan.FromMinutes(2), storage);
                var live = await PrepareCompletionAsync(writer, liveKey, clock, TimeSpan.FromMinutes(5), storage);
                var queued = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryQueueAsync(queuedKey, token));

                clock.UtcNow = Now.AddMinutes(2);
                await using var maintenance = CreateTenantContext(database, tenant);
                var pass = new FeedbackExportMaintenancePass(new EfFeedbackExportWorkReconciliation(maintenance, clock),
                    new FeedbackExportCleanupSweep(new EfFeedbackExportRetiredClaims(maintenance),
                        new FeedbackExportClaimCleanup(new EfFeedbackExportCleanupInventory(maintenance, clock), storage)),
                    new EfFeedbackExportQueueHealth(maintenance, clock));

                Assert.Equal(default, await pass.RunAsync(tenant, Guid.NewGuid(), 1, 100, 100, null, token));
                Assert.Equal(default, await pass.RunAsync(Guid.NewGuid(), requester, 1, 100, 100, null, token));

                var first = await pass.RunAsync(tenant, requester, 1, 1, 1, null, token);
                var retiredReady = new FeedbackExportRetiredClaim(readyKey, prepared.Verified.ClaimToken);
                Assert.Equal(new FeedbackExportReconciliationResult(1, 1, 0), first.Reconciliation);
                Assert.Equal(new FeedbackExportCleanupSweepResult(1, 1, 0, retiredReady), first.Cleanup);
                Assert.Equal(new FeedbackExportQueueHealth(4, 1, 0, 1, 0, 0, 1, 0, 1), first.Health);
                foreach (var manifest in ready.Artifacts)
                    Assert.False(await storage.ExistsAsync(FeedbackExportArtifactStorage.StorageKey(manifest), token));
                foreach (var manifest in exhausted.Reserved.Artifacts.Concat(live.Reserved.Artifacts))
                    Assert.True(await storage.ExistsAsync(FeedbackExportArtifactStorage.StorageKey(manifest), token));

                // Start a new sweep rather than assuming that its previous
                // continuation includes newly retired claims behind the cursor.
                var restartedStorage = new LocalFeedbackExportClaimStorage(options);
                await using var restartedDb = CreateTenantContext(database, tenant);
                var restartedPass = new FeedbackExportMaintenancePass(new EfFeedbackExportWorkReconciliation(restartedDb, clock),
                    new FeedbackExportCleanupSweep(new EfFeedbackExportRetiredClaims(restartedDb),
                        new FeedbackExportClaimCleanup(new EfFeedbackExportCleanupInventory(restartedDb, clock), restartedStorage)),
                    new EfFeedbackExportQueueHealth(restartedDb, clock));
                var second = await restartedPass.RunAsync(tenant, requester, 1, 100, 100, null, token);
                Assert.Equal(new FeedbackExportReconciliationResult(1, 0, 1), second.Reconciliation);
                Assert.Equal(new FeedbackExportCleanupSweepResult(2, 2, 0, null), second.Cleanup);
                Assert.Equal(new FeedbackExportQueueHealth(4, 1, 0, 1, 0, 0, 0, 0, 2), second.Health);

                foreach (var manifest in ready.Artifacts.Concat(exhausted.Reserved.Artifacts))
                {
                    var path = FeedbackExportArtifactStorage.StorageKey(manifest);
                    Assert.False(await restartedStorage.ExistsAsync(path, token));
                    using var bytes = new MemoryStream([42]);
                    Assert.False((await restartedStorage.SaveAsync(path, bytes, "application/octet-stream", token)).IsSuccess);
                }
                foreach (var manifest in live.Reserved.Artifacts)
                    Assert.True(await restartedStorage.ExistsAsync(FeedbackExportArtifactStorage.StorageKey(manifest), token));

                var terminalReady = Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(readyKey, token));
                Assert.Equal(SurveyFeedbackExportExecutionState.Expired, terminalReady.State);
                Assert.Equal(ready.VersionNo + 1, terminalReady.VersionNo);
                Assert.Equal(ready.Artifacts.ToArray(), terminalReady.Artifacts.ToArray());
                var terminalExhausted = Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(exhaustedKey, token));
                Assert.Equal(SurveyFeedbackExportExecutionState.Failed, terminalExhausted.State);
                Assert.Equal(exhausted.Reserved.ExecutionVersionNo + 1, terminalExhausted.VersionNo);
                Assert.Equal(live.Reserved.ExecutionVersionNo, Assert.IsType<SurveyFeedbackExportExecution>(
                    await store.ReadAsync(liveKey, token)).VersionNo);
                Assert.Equal(queued.VersionNo, Assert.IsType<SurveyFeedbackExportExecution>(
                    await store.ReadAsync(queuedKey, token)).VersionNo);
                Assert.Null(await store.ReadAsync(legacyKey, token));
                Assert.Equal(12, await restartedDb.Set<SurveyFeedbackExportArtifactReservation>().CountAsync(token));

                var replay = await restartedPass.RunAsync(tenant, requester, 1, 100, 100, null, token);
                Assert.Equal(default, replay.Reconciliation);
                Assert.Equal(second.Cleanup, replay.Cleanup);
                Assert.Equal(second.Health, replay.Health);
            }
            finally
            {
                root.Delete(recursive: true);
            }
        });
}
