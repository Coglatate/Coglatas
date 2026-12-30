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
    public Task CleanupSweepSealsRetiredLocalArtifactsAcrossRestartAndPreservesReadyUntilExpiry() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, _, activity) =>
        {
            // Like the existing claim-storage regression, this test uses a
            // dedicated volatile Linux mount. It does not qualify power loss.
            Assert.True(OperatingSystem.IsLinux() && Directory.Exists("/dev/shm"),
                "Native claim-storage qualification requires a Linux shared-memory mount.");
            var root = Directory.CreateDirectory(Path.Combine("/dev/shm", "aq-native-sweep-" + Guid.NewGuid().ToString("N")));
            try
            {
                var retiredKey = await SeedAsync(database, host, activity, Now.AddMinutes(10));
                var activeKey = await SeedAsync(database, host, activity, Now.AddMinutes(10));
                var readyKey = await SeedAsync(database, host, activity, Now.AddMinutes(4));
                var clock = new TestClock();
                var token = CancellationToken.None;
                var options = Options.Create(new FileStorageOptions { RootPath = root.FullName });
                var storage = new LocalFeedbackExportClaimStorage(options);
                await using var writer = CreateTenantContext(database, retiredKey.TenantId);
                var store = new EfFeedbackExportExecutionStore(writer, clock);
                var retired = await PrepareCompletionAsync(writer, retiredKey, clock, files: storage);
                var active = await PrepareCompletionAsync(writer, activeKey, clock, TimeSpan.FromMinutes(1), storage);
                var preparedReady = await PrepareCompletionAsync(writer, readyKey, clock, files: storage);
                var ready = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryCompleteAsync(readyKey,
                    preparedReady.Reserved.ExecutionVersionNo, preparedReady.Verified.ClaimToken, preparedReady.Verified, token));
                var cancelled = Assert.IsType<SurveyFeedbackExportExecution>(
                    await store.TryCancelAsync(retiredKey, retired.Reserved.ExecutionVersionNo, token));

                foreach (var manifest in retired.Reserved.Artifacts.Concat(active.Reserved.Artifacts).Concat(ready.Artifacts))
                    Assert.True(await storage.ExistsAsync(FeedbackExportArtifactStorage.StorageKey(manifest), token));

                clock.UtcNow = Now.AddMinutes(1);
                await using var maintenance = CreateTenantContext(database, retiredKey.TenantId);
                var sweep = new FeedbackExportCleanupSweep(new EfFeedbackExportRetiredClaims(maintenance),
                    new FeedbackExportClaimCleanup(new EfFeedbackExportCleanupInventory(maintenance, clock), storage));
                Assert.Equal(default, await sweep.ReconcilePageAsync(retiredKey.TenantId, Guid.NewGuid(), null, 10, token));
                Assert.Equal(new FeedbackExportCleanupSweepResult(1, 1, 0, null),
                    await sweep.ReconcilePageAsync(retiredKey.TenantId, retiredKey.RequesterId, null, 10, token));

                var restartedStorage = new LocalFeedbackExportClaimStorage(options);
                foreach (var manifest in retired.Reserved.Artifacts)
                {
                    var path = FeedbackExportArtifactStorage.StorageKey(manifest);
                    Assert.False(await restartedStorage.ExistsAsync(path, token));
                    using var bytes = new MemoryStream([42]);
                    Assert.False((await restartedStorage.SaveAsync(path, bytes, "application/octet-stream", token)).IsSuccess);
                }

                foreach (var manifest in active.Reserved.Artifacts)
                    Assert.True(await restartedStorage.ExistsAsync(FeedbackExportArtifactStorage.StorageKey(manifest), token));
                var reader = new FeedbackExportArtifactStorage(restartedStorage, clock);
                foreach (var manifest in ready.Artifacts)
                {
                    var read = await reader.ReadReadyAsync(ready, manifest.Format, token);
                    Assert.True(read.IsSuccess);
                    Assert.Equal(manifest.ContentLength, read.Value!.LongLength);
                }

                // Even at request expiry the Ready claim is protected until
                // the checkpoint commits its terminal transition.
                clock.UtcNow = ready.ExpiresAtUtc;
                await using var restartedDb = CreateTenantContext(database, retiredKey.TenantId);
                var restartedSweep = new FeedbackExportCleanupSweep(new EfFeedbackExportRetiredClaims(restartedDb),
                    new FeedbackExportClaimCleanup(new EfFeedbackExportCleanupInventory(restartedDb, clock), restartedStorage));
                Assert.Equal(new FeedbackExportCleanupSweepResult(1, 1, 0, null),
                    await restartedSweep.ReconcilePageAsync(retiredKey.TenantId, retiredKey.RequesterId, null, 10, token));
                foreach (var manifest in ready.Artifacts)
                    Assert.True(await restartedStorage.ExistsAsync(FeedbackExportArtifactStorage.StorageKey(manifest), token));

                var expired = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryExpireAsync(readyKey, ready.VersionNo, token));
                Assert.Equal(new FeedbackExportCleanupSweepResult(2, 2, 0, null),
                    await restartedSweep.ReconcilePageAsync(retiredKey.TenantId, retiredKey.RequesterId, null, 10, token));
                foreach (var manifest in ready.Artifacts)
                    Assert.False(await restartedStorage.ExistsAsync(FeedbackExportArtifactStorage.StorageKey(manifest), token));
                foreach (var manifest in active.Reserved.Artifacts)
                    Assert.True(await restartedStorage.ExistsAsync(FeedbackExportArtifactStorage.StorageKey(manifest), token));

                var persisted = Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(readyKey, token));
                Assert.Equal(expired.VersionNo, persisted.VersionNo);
                Assert.Equal(ready.Artifacts.ToArray(), persisted.Artifacts.ToArray());
                Assert.Equal(cancelled.VersionNo, Assert.IsType<SurveyFeedbackExportExecution>(
                    await store.ReadAsync(retiredKey, token)).VersionNo);
                Assert.Equal(active.Reserved.ExecutionVersionNo, Assert.IsType<SurveyFeedbackExportExecution>(
                    await store.ReadAsync(activeKey, token)).VersionNo);
                Assert.Equal(12, await restartedDb.Set<SurveyFeedbackExportArtifactReservation>().CountAsync(token));
            }
            finally
            {
                root.Delete(recursive: true);
            }
        });
}
