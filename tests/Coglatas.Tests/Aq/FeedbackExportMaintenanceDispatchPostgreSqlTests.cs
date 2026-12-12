using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Infrastructure.Files;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Infrastructure.Persistence.SurveyFeedback;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace Coglatas.Tests.Aq;

public sealed partial class FeedbackExportExecutionStorePostgreSqlTests
{
    [PostgreSqlFact]
    public Task MaintenanceDispatchResumesRetiredClaimsAcrossFreshNativeScopes() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, _, activity) =>
        {
            Assert.True(OperatingSystem.IsLinux() && Directory.Exists("/dev/shm"),
                "Native claim-storage qualification requires a Linux shared-memory mount.");
            var root = Directory.CreateDirectory(Path.Combine("/dev/shm", "aq-maintenance-dispatch-" + Guid.NewGuid().ToString("N")));
            try
            {
                var first = await SeedAsync(database, host, activity, Now.AddMinutes(2));
                var second = await SeedAsync(database, host, activity, Now.AddMinutes(2));
                var live = await SeedAsync(database, host, activity, Now.AddMinutes(10));
                var clock = new TestClock();
                var token = CancellationToken.None;
                var storage = new LocalFeedbackExportClaimStorage(
                    Options.Create(new FileStorageOptions { RootPath = root.FullName }));

                await using var writer = CreateTenantContext(database, first.TenantId);
                var store = new EfFeedbackExportExecutionStore(writer, clock);
                var firstClaim = await PrepareCompletionAsync(writer, first, clock, files: storage);
                var secondClaim = await PrepareCompletionAsync(writer, second, clock, files: storage);
                var active = await PrepareCompletionAsync(writer, live, clock, TimeSpan.FromMinutes(5), storage);
                Assert.NotNull(await store.TryCompleteAsync(first, firstClaim.Reserved.ExecutionVersionNo,
                    firstClaim.Verified.ClaimToken, firstClaim.Verified, token));
                Assert.NotNull(await store.TryCompleteAsync(second, secondClaim.Reserved.ExecutionVersionNo,
                    secondClaim.Verified.ClaimToken, secondClaim.Verified, token));

                var factory = new NativeMaintenanceDispatchFactory(database, first.TenantId, first.RequesterId, storage, clock);
                await using var reader = CreateTenantContext(database, first.TenantId);
                var dispatch = new FeedbackExportMaintenanceDispatch(
                    new EfFeedbackExportMaintenanceScopes(reader, clock), factory);
                var empty = await dispatch.RunPageAsync(first.TenantId, 3, 1, 10, 1, null, token);
                Assert.Empty(empty.Observations);
                Assert.Null(empty.Continuation);

                clock.UtcNow = Now.AddMinutes(2);
                var page = await dispatch.RunPageAsync(first.TenantId, 3, 1, 10, 1, null, token);
                var initial = Assert.Single(page.Observations).Receipt!.Value;
                Assert.Equal(new FeedbackExportReconciliationResult(2, 2, 0), initial.Reconciliation);
                Assert.Equal(1, initial.Cleanup.WithoutErrorCount);
                var cursor = Assert.IsType<FeedbackExportMaintenanceDispatchPosition>(page.Continuation);
                Assert.NotNull(cursor.CleanupAfter);
                var ordered = new[] { firstClaim, secondClaim }
                    .OrderBy(claim => claim.Claimed.ExportRequestId).ToArray();
                Assert.Equal(ordered[0].Claimed.ExportRequestId, cursor.CleanupAfter!.Value.Key.ExportRequestId);

                foreach (var item in ordered[0].Reserved.Artifacts)
                    Assert.False(await storage.ExistsAsync(FeedbackExportArtifactStorage.StorageKey(item), token));
                foreach (var item in ordered[1].Reserved.Artifacts)
                    Assert.True(await storage.ExistsAsync(FeedbackExportArtifactStorage.StorageKey(item), token));

                var resumed = await dispatch.RunPageAsync(first.TenantId, 3, 1, 10, 1, page.Continuation, token);
                var resumedReceipt = Assert.Single(resumed.Observations).Receipt!.Value;
                Assert.Equal(default, resumedReceipt.Reconciliation);
                Assert.Equal(1, resumedReceipt.Cleanup.WithoutErrorCount);
                Assert.Equal(ordered[1].Claimed.ExportRequestId,
                    resumed.Continuation!.Value.CleanupAfter!.Value.Key.ExportRequestId);

                var exhausted = await dispatch.RunPageAsync(first.TenantId, 3, 1, 10, 1, resumed.Continuation, token);
                Assert.Equal(default, Assert.Single(exhausted.Observations).Receipt!.Value.Cleanup);
                Assert.NotNull(exhausted.Continuation);
                Assert.Null(exhausted.Continuation.Value.CleanupAfter);
                var end = await dispatch.RunPageAsync(first.TenantId, 3, 1, 10, 1, exhausted.Continuation, token);
                Assert.Empty(end.Observations);
                Assert.Null(end.Continuation);

                foreach (var item in firstClaim.Reserved.Artifacts.Concat(secondClaim.Reserved.Artifacts))
                    Assert.False(await storage.ExistsAsync(FeedbackExportArtifactStorage.StorageKey(item), token));
                foreach (var item in active.Reserved.Artifacts)
                    Assert.True(await storage.ExistsAsync(FeedbackExportArtifactStorage.StorageKey(item), token));
                Assert.Equal(SurveyFeedbackExportExecutionState.Expired,
                    Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(first, token)).State);
                Assert.Equal(SurveyFeedbackExportExecutionState.Expired,
                    Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(second, token)).State);
                Assert.Equal(active.Reserved.ExecutionVersionNo,
                    Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(live, token)).VersionNo);
                Assert.Equal(12, await reader.Set<SurveyFeedbackExportArtifactReservation>().CountAsync(token));
                Assert.Equal(3, factory.Contexts.Count);
                Assert.Equal(3, factory.Disposed);
                Assert.Equal(0, factory.Active);
            }
            finally
            {
                root.Delete(recursive: true);
            }
        });

    // Only the explicit synthetic fixture authority is admitted. Production
    // worker identity, tenant enumeration and DI registration are separate.
    private sealed class NativeMaintenanceDispatchFactory(string database, Guid tenantId, Guid requesterId,
        LocalFeedbackExportClaimStorage storage, TestClock clock) : IFeedbackExportMaintenanceScopeFactory
    {
        public HashSet<Guid> Contexts { get; } = [];
        public int Active { get; private set; }
        public int Disposed { get; private set; }

        public async Task<IFeedbackExportMaintenanceScope?> TryOpenAsync(
            FeedbackExportMaintenanceScopePosition position, CancellationToken token)
        {
            token.ThrowIfCancellationRequested();
            if (position.TenantId != tenantId || position.RequesterId != requesterId)
                return null;
            Assert.Equal(0, Active);
            var db = CreateTenantContext(database, tenantId);
            try
            {
                Assert.True(Contexts.Add(db.ContextId.InstanceId));
                var pass = new FeedbackExportMaintenancePass(new EfFeedbackExportWorkReconciliation(db, clock),
                    new FeedbackExportCleanupSweep(new EfFeedbackExportRetiredClaims(db),
                        new FeedbackExportClaimCleanup(new EfFeedbackExportCleanupInventory(db, clock), storage)),
                    new EfFeedbackExportQueueHealth(db, clock));
                Active++;
                return new Scope(this, db, pass, position);
            }
            catch
            {
                await db.DisposeAsync();
                throw;
            }
        }

        private sealed class Scope(NativeMaintenanceDispatchFactory owner, AppDbContext db,
            FeedbackExportMaintenancePass pass, FeedbackExportMaintenanceScopePosition position)
            : IFeedbackExportMaintenanceScope
        {
            public Task<FeedbackExportMaintenancePassResult> RunAsync(int maximumAttempts, int reconciliationLimit,
                int cleanupLimit, FeedbackExportRetiredClaim? cleanupAfter, CancellationToken token) =>
                pass.RunAsync(position.TenantId, position.RequesterId, maximumAttempts,
                    reconciliationLimit, cleanupLimit, cleanupAfter, token);

            public async ValueTask DisposeAsync()
            {
                await db.DisposeAsync();
                owner.Active--;
                owner.Disposed++;
            }
        }
    }
}
