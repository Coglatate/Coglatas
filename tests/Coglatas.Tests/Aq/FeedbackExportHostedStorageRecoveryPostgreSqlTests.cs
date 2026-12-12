using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Infrastructure.Files;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Infrastructure.Persistence.SurveyFeedback;
using Coglatas.Tests.PostgreSql;
using Coglatas.Web.SurveyFeedback;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;

namespace Coglatas.Tests.Aq;

public sealed partial class FeedbackExportExecutionStorePostgreSqlTests
{
    [PostgreSqlFact]
    public Task DedicatedStorageMaintenanceHostReconcilesExpiredArtifactsAndPreservesLiveClaimsAcrossRestart() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, _, activity) =>
        {
            Assert.True(OperatingSystem.IsLinux() && Directory.Exists("/dev/shm"),
                "Native claim-storage qualification requires a Linux shared-memory mount.");
            var root = Directory.CreateDirectory(Path.Combine("/dev/shm", "aq-hosted-storage-recovery-" + Guid.NewGuid().ToString("N")));
            try
            {
                var expiredKey = await SeedAsync(database, host, activity, Now.AddMinutes(2));
                var readyKey = await SeedAsync(database, host, activity, Now.AddMinutes(10));
                var activeKey = await SeedAsync(database, host, activity, Now.AddMinutes(10));
                var clock = new TestClock();
                var token = CancellationToken.None;
                var firstProbe = new NativeHostingProbe();
                await using var firstHost = BuildDedicatedMaintenanceHost(database, expiredKey, clock, root.FullName, firstProbe);
                var storage = firstHost.GetRequiredService<LocalFeedbackExportClaimStorage>();

                await using var writer = CreateTenantContext(database, expiredKey.TenantId);
                var store = new EfFeedbackExportExecutionStore(writer, clock);
                var expiring = await PrepareCompletionAsync(writer, expiredKey, clock, files: storage);
                var live = await PrepareCompletionAsync(writer, readyKey, clock, files: storage);
                var active = await PrepareCompletionAsync(writer, activeKey, clock, TimeSpan.FromMinutes(5), storage);
                var expiredReady = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryCompleteAsync(
                    expiredKey, expiring.Reserved.ExecutionVersionNo, expiring.Verified.ClaimToken, expiring.Verified, token));
                var liveReady = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryCompleteAsync(
                    readyKey, live.Reserved.ExecutionVersionNo, live.Verified.ClaimToken, live.Verified, token));

                foreach (var manifest in expiredReady.Artifacts.Concat(liveReady.Artifacts).Concat(active.Reserved.Artifacts))
                    Assert.True(await storage.ExistsAsync(FeedbackExportArtifactStorage.StorageKey(manifest), token));

                clock.UtcNow = expiredReady.ExpiresAtUtc;
                await RunDedicatedMaintenanceWorkerAsync(firstHost, firstProbe, expiredKey, token);
                var expired = Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(expiredKey, token));
                Assert.Equal(SurveyFeedbackExportExecutionState.Expired, expired.State);
                Assert.Equal(expiredReady.VersionNo + 1, expired.VersionNo);
                Assert.Equal(expiredReady.Artifacts.ToArray(), expired.Artifacts.ToArray());

                foreach (var manifest in expired.Artifacts)
                    Assert.False(await storage.ExistsAsync(FeedbackExportArtifactStorage.StorageKey(manifest), token));

                // Rebuild the provider and worker, using the same dedicated root.
                // Recovery must remain safe without the previous in-memory cursor.
                var restartProbe = new NativeHostingProbe();
                await using var restartedHost = BuildDedicatedMaintenanceHost(database, expiredKey, clock, root.FullName, restartProbe);
                var restartedStorage = restartedHost.GetRequiredService<LocalFeedbackExportClaimStorage>();
                Assert.NotSame(storage, restartedStorage);
                await RunDedicatedMaintenanceWorkerAsync(restartedHost, restartProbe, expiredKey, token);

                await using var readScope = restartedHost.CreateAsyncScope();
                Assert.Same(restartedStorage, readScope.ServiceProvider.GetRequiredService<IFeedbackExportClaimStorage>());
                var artifactStorage = readScope.ServiceProvider.GetRequiredService<FeedbackExportArtifactStorage>();
                foreach (var manifest in expired.Artifacts)
                {
                    var path = FeedbackExportArtifactStorage.StorageKey(manifest);
                    Assert.False(await restartedStorage.ExistsAsync(path, token));
                    using var bytes = new MemoryStream([42]);
                    Assert.False((await restartedStorage.SaveAsync(path, bytes, "application/octet-stream", token)).IsSuccess);
                }

                var persistedLive = Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(readyKey, token));
                Assert.Equal(SurveyFeedbackExportExecutionState.Ready, persistedLive.State);
                Assert.Equal(liveReady.VersionNo, persistedLive.VersionNo);
                Assert.Equal(liveReady.Artifacts.ToArray(), persistedLive.Artifacts.ToArray());
                foreach (var manifest in persistedLive.Artifacts)
                {
                    var read = await artifactStorage.ReadReadyAsync(persistedLive, manifest.Format, token);
                    Assert.True(read.IsSuccess);
                    Assert.Equal(manifest.ContentLength, read.Value!.LongLength);
                }

                var persistedActive = Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(activeKey, token));
                Assert.Equal(SurveyFeedbackExportExecutionState.Building, persistedActive.State);
                Assert.Equal(active.Reserved.ExecutionVersionNo, persistedActive.VersionNo);
                Assert.Equal(active.Verified.ClaimToken, persistedActive.ClaimToken);
                foreach (var manifest in active.Reserved.Artifacts)
                    Assert.True(await restartedStorage.ExistsAsync(FeedbackExportArtifactStorage.StorageKey(manifest), token));

                var recovered = Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(expiredKey, token));
                Assert.Equal(expired.VersionNo, recovered.VersionNo);
                Assert.Equal(expired.Artifacts.ToArray(), recovered.Artifacts.ToArray());
                Assert.Equal(12, await writer.Set<SurveyFeedbackExportArtifactReservation>().CountAsync(token));
                Assert.Empty(await writer.Set<SurveyFeedbackExportStoredGrant>().ToArrayAsync(token));
                Assert.Empty(await writer.Set<SurveyFeedbackExportGrant>().ToArrayAsync(token));
            }
            finally
            {
                root.Delete(recursive: true);
            }
        });

    private static ServiceProvider BuildDedicatedMaintenanceHost(string database, FeedbackExportExecutionKey key,
        TestClock clock, string root, NativeHostingProbe probe)
    {
        var services = new ServiceCollection();
        services.AddSingleton<IClock>(clock);
        services.AddScoped<IFeedbackExportMaintenanceAuthority>(_ =>
            new NativeHostingAuthority(key.TenantId, key.RequesterId, probe));
        FeedbackExportLocalStorageHosting.Add(services, root);
        FeedbackExportMaintenanceHosting.Add(services, new FeedbackExportMaintenanceCyclePolicy(key.TenantId, 3, 2, 4, 4, 1),
            new DbContextOptionsBuilder<AppDbContext>().UseNpgsql(database).Options,
            TimeSpan.FromDays(1), TimeProvider.System);
        return services.BuildServiceProvider(new ServiceProviderOptions
        {
            ValidateScopes = true,
            ValidateOnBuild = true
        });
    }

    private static async Task RunDedicatedMaintenanceWorkerAsync(IServiceProvider provider, NativeHostingProbe probe,
        FeedbackExportExecutionKey key, CancellationToken token)
    {
        var worker = Assert.IsType<FeedbackExportMaintenanceWorker>(Assert.Single(provider.GetServices<IHostedService>()));
        await worker.StartAsync(token);
        try
        {
            await probe.Disposed.Task.WaitAsync(TimeSpan.FromSeconds(30), token);
        }
        finally
        {
            using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(10));
            await worker.StopAsync(stop.Token);
        }

        Assert.NotNull(worker.ExecuteTask);
        Assert.False(worker.ExecuteTask.IsFaulted);
        Assert.Equal(new FeedbackExportMaintenanceAuthorityTarget[]
        {
            new(key.TenantId, null, null),
            new(key.TenantId, key.RequesterId, 3)
        }, probe.Requests.ToArray());
    }
}
