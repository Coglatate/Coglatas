using Coglatas.Application.Common;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Infrastructure.Persistence.SurveyFeedback;
using Coglatas.Tests.PostgreSql;

namespace Coglatas.Tests.Aq;

public sealed partial class FeedbackExportExecutionStorePostgreSqlTests
{
    [PostgreSqlFact]
    public Task MaintenanceTenantPageRequiresIndependentAuthorityAndDisposesNativeContexts() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, _, activity) =>
        {
            var key = await SeedAsync(database, host, activity, Now.AddMinutes(2));
            var clock = new TestClock();
            var token = CancellationToken.None;
            await using var writer = CreateTenantContext(database, key.TenantId);
            var store = new EfFeedbackExportExecutionStore(writer, clock);
            Assert.NotNull(await store.TryQueueAsync(key, token));
            clock.UtcNow = Now.AddMinutes(2);

            var policy = new FeedbackExportMaintenanceCyclePolicy(key.TenantId, 3, 1, 1, 1, 1);
            var factory = new TenantPageFixtureContexts(database, key.TenantId, key.RequesterId);
            var runner = new EfFeedbackExportMaintenanceTenantPageRunner(factory, clock, new TenantPageNoCleanupStorage());

            factory.TenantAllowed = false;
            Assert.Null(await runner.TryRunPageAsync(policy, null, token));
            Assert.Empty(factory.RequesterRequests);
            Assert.Empty(factory.Opened);
            factory.TenantAllowed = true;

            factory.WrongTenant = true;
            await Assert.ThrowsAsync<InvalidOperationException>(() => runner.TryRunPageAsync(policy, null, token));
            Assert.Empty(factory.RequesterRequests);
            AssertTenantPageContextsDisposed(factory.Opened);
            factory.WrongTenant = false;

            factory.RequesterAllowed = false;
            var denied = Assert.IsType<FeedbackExportMaintenanceDispatchResult>(
                await runner.TryRunPageAsync(policy, null, token));
            Assert.Null(Assert.Single(denied.Observations).Receipt);
            Assert.Equal(SurveyFeedbackExportExecutionState.Queued,
                Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(key, token)).State);
            AssertTenantPageContextsDisposed(factory.Opened);

            factory.RequesterAllowed = true;
            factory.ReuseReader = true;
            await Assert.ThrowsAsync<InvalidOperationException>(() => runner.TryRunPageAsync(policy, null, token));
            Assert.Equal(SurveyFeedbackExportExecutionState.Queued,
                Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(key, token)).State);
            AssertTenantPageContextsDisposed(factory.Opened);
            factory.ReuseReader = false;

            var completed = Assert.IsType<FeedbackExportMaintenanceDispatchResult>(
                await runner.TryRunPageAsync(policy, null, token));
            var receipt = Assert.Single(completed.Observations).Receipt!.Value;
            Assert.Equal(new FeedbackExportReconciliationResult(1, 1, 0), receipt.Reconciliation);
            Assert.Equal(default, receipt.Cleanup);
            Assert.Equal(new FeedbackExportQueueHealth(1, 0, 0, 0, 0, 0, 0, 0, 1), receipt.Health);
            Assert.Equal(SurveyFeedbackExportExecutionState.Expired,
                Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(key, token)).State);
            Assert.NotNull(completed.Continuation);
            AssertTenantPageContextsDisposed(factory.Opened);

            var end = Assert.IsType<FeedbackExportMaintenanceDispatchResult>(
                await runner.TryRunPageAsync(policy, completed.Continuation, token));
            Assert.Empty(end.Observations);
            Assert.Null(end.Continuation);
            Assert.Equal(6, factory.TenantRequests);
            Assert.Equal(3, factory.RequesterRequests.Count);
            Assert.All(factory.RequesterRequests, position =>
                Assert.Equal(new FeedbackExportMaintenanceScopePosition(key.TenantId, key.RequesterId, 3), position));
            Assert.Equal(6, factory.Opened.Count);
            AssertTenantPageContextsDisposed(factory.Opened);
        });

    [Fact]
    public async Task MaintenanceTenantPageRejectsInvalidPolicyAndCursorBeforeContextAcquisition()
    {
        var tenant = Guid.NewGuid();
        var requester = Guid.NewGuid();
        var policy = new FeedbackExportMaintenanceCyclePolicy(tenant, 3, 1, 1, 1, 1);
        var factory = new TenantPageFixtureContexts(string.Empty, tenant, requester);
        var runner = new EfFeedbackExportMaintenanceTenantPageRunner(factory, new TestClock(), new TenantPageNoCleanupStorage());
        var token = CancellationToken.None;

        await Assert.ThrowsAsync<ArgumentException>(() =>
            runner.TryRunPageAsync(policy with { TenantId = Guid.Empty }, null, token));
        await Assert.ThrowsAsync<ArgumentOutOfRangeException>(() =>
            runner.TryRunPageAsync(policy with { ScopeLimit = 101 }, null, token));
        await Assert.ThrowsAsync<ArgumentException>(() => runner.TryRunPageAsync(policy,
            new FeedbackExportMaintenanceDispatchPosition(new(tenant, requester, 4), null), token));
        await Assert.ThrowsAsync<ArgumentException>(() => runner.TryRunPageAsync(policy,
            new FeedbackExportMaintenanceDispatchPosition(new(tenant, requester, 3),
                new FeedbackExportRetiredClaim(new FeedbackExportExecutionKey(tenant, Guid.NewGuid(), Guid.NewGuid()),
                    Guid.NewGuid())), token));
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
            runner.TryRunPageAsync(policy, null, new CancellationToken(true)));
        Assert.Equal(0, factory.TenantRequests);
        Assert.Empty(factory.RequesterRequests);
    }

    private static void AssertTenantPageContextsDisposed(IEnumerable<AppDbContext> contexts) =>
        Assert.All(contexts, db => Assert.Throws<ObjectDisposedException>(() => { _ = db.Model; }));

    private sealed class TenantPageFixtureContexts(string database, Guid tenantId, Guid requesterId)
        : IFeedbackExportMaintenanceContextFactory
    {
        private AppDbContext? _reader;
        public bool TenantAllowed { get; set; } = true;
        public bool RequesterAllowed { get; set; } = true;
        public bool WrongTenant { get; set; }
        public bool ReuseReader { get; set; }
        public int TenantRequests { get; private set; }
        public List<FeedbackExportMaintenanceScopePosition> RequesterRequests { get; } = [];
        public List<AppDbContext> Opened { get; } = [];

        public Task<AppDbContext?> TryOpenTenantAsync(Guid tenant, CancellationToken token)
        {
            token.ThrowIfCancellationRequested();
            TenantRequests++;
            if (!TenantAllowed || tenant != tenantId)
                return Task.FromResult<AppDbContext?>(null);
            var db = CreateTenantContext(database, WrongTenant ? Guid.NewGuid() : tenant);
            _reader = db;
            Opened.Add(db);
            return Task.FromResult<AppDbContext?>(db);
        }

        public Task<AppDbContext?> TryOpenRequesterAsync(FeedbackExportMaintenanceScopePosition position,
            CancellationToken token)
        {
            token.ThrowIfCancellationRequested();
            RequesterRequests.Add(position);
            if (!RequesterAllowed || position.TenantId != tenantId || position.RequesterId != requesterId)
                return Task.FromResult<AppDbContext?>(null);
            if (ReuseReader)
                return Task.FromResult(_reader);
            var db = CreateTenantContext(database, tenantId);
            Opened.Add(db);
            return Task.FromResult<AppDbContext?>(db);
        }
    }

    private sealed class TenantPageNoCleanupStorage : IFeedbackExportClaimStorage
    {
        public Task<Result> SealAndDeleteAsync(FeedbackExportExecutionKey key, Guid claimToken,
            IReadOnlyList<SurveyFeedbackExportArtifactManifest> artifacts, CancellationToken cancellationToken) =>
            throw new InvalidOperationException("The queued-only fixture has no retired storage claim.");
    }
}
