using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Infrastructure.Persistence.SurveyFeedback;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Tests.Aq;

public sealed class FeedbackExportMaintenanceContextFactoryTests
{
    private static readonly Guid Tenant = Guid.NewGuid();
    private static readonly Guid Requester = Guid.NewGuid();
    private static readonly CancellationToken Token = CancellationToken.None;
    private static readonly FeedbackExportMaintenanceScopePosition Position = new(Tenant, Requester, 3);

    [Fact]
    public async Task IndependentlyAuthorizesEveryContextAndCreatesFreshInstances()
    {
        var authority = new ProbeAuthority();
        var factory = CreateFactory(authority);
        await using var reader = Assert.IsType<AppDbContext>(await factory.TryOpenTenantAsync(Tenant, Token));
        await using var first = Assert.IsType<AppDbContext>(await factory.TryOpenRequesterAsync(Position, Token));
        await using var second = Assert.IsType<AppDbContext>(await factory.TryOpenRequesterAsync(Position, Token));

        Assert.True(reader.Database.IsNpgsql());
        Assert.NotEqual(reader.ContextId.InstanceId, first.ContextId.InstanceId);
        Assert.NotEqual(first.ContextId.InstanceId, second.ContextId.InstanceId);
        Assert.Equal(new FeedbackExportMaintenanceAuthorityTarget[]
        {
            new(Tenant, null, null),
            new(Tenant, Requester, 3),
            new(Tenant, Requester, 3)
        }, authority.Requests.ToArray());

        // A previous successful acquisition cannot authorize the next one.
        authority.Decide = _ => null;
        Assert.Null(await factory.TryOpenRequesterAsync(Position, Token));
        Assert.Null(await factory.TryOpenTenantAsync(Tenant, Token));
        Assert.Equal(5, authority.Requests.Count);
    }

    [Fact]
    public async Task RejectsWrongTenantRequesterPolicyAndOperationBindings()
    {
        var authority = new ProbeAuthority();
        var factory = CreateFactory(authority);
        foreach (var wrong in new FeedbackExportMaintenanceAuthorityTarget[]
        {
            new(Guid.NewGuid(), Requester, 3),
            new(Tenant, Guid.NewGuid(), 3),
            new(Tenant, Requester, 4),
            new(Tenant, null, null)
        })
        {
            authority.Decide = _ => new(wrong, "synthetic-maintenance");
            await Assert.ThrowsAsync<InvalidOperationException>(() =>
                factory.TryOpenRequesterAsync(Position, Token));
        }

        authority.Decide = _ => new(new(Tenant, Requester, 3), "synthetic-maintenance");
        await Assert.ThrowsAsync<InvalidOperationException>(() => factory.TryOpenTenantAsync(Tenant, Token));
        authority.Decide = target => new(target, " ");
        await Assert.ThrowsAsync<InvalidOperationException>(() => factory.TryOpenTenantAsync(Tenant, Token));
    }

    [Fact]
    public async Task RejectsInvalidRequestsBeforeAuthorityAndPropagatesCancellationAndFailures()
    {
        var authority = new ProbeAuthority();
        var factory = CreateFactory(authority);

        await Assert.ThrowsAsync<ArgumentException>(() => factory.TryOpenTenantAsync(Guid.Empty, Token));
        await Assert.ThrowsAsync<ArgumentException>(() =>
            factory.TryOpenRequesterAsync(Position with { RequesterId = Guid.Empty }, Token));
        await Assert.ThrowsAsync<ArgumentOutOfRangeException>(() =>
            factory.TryOpenRequesterAsync(Position with { MaximumAttempts = 0 }, Token));
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
            factory.TryOpenTenantAsync(Tenant, new CancellationToken(true)));
        Assert.Empty(authority.Requests);

        using var source = new CancellationTokenSource();
        var cancellationAuthority = new ProbeAuthority { CancelOnDecision = source };
        var cancellationFactory = CreateFactory(cancellationAuthority);
        var cancelledToken = source.Token;
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
            cancellationFactory.TryOpenTenantAsync(Tenant, cancelledToken));
        Assert.Single(cancellationAuthority.Requests);

        authority.Decide = _ => throw new IOException("Synthetic authority unavailable.");
        await Assert.ThrowsAsync<IOException>(() => factory.TryOpenTenantAsync(Tenant, Token));
        Assert.Single(authority.Requests);
    }

    [Fact]
    public async Task RejectsNonPostgreSqlOptionsEvenWithAffirmativeAuthority()
    {
        var authority = new ProbeAuthority();
        var options = new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString("N")).Options;
        var factory = new EfFeedbackExportMaintenanceContextFactory(options, authority);

        await Assert.ThrowsAsync<InvalidOperationException>(() => factory.TryOpenTenantAsync(Tenant, Token));
        Assert.Single(authority.Requests);
    }

    private static EfFeedbackExportMaintenanceContextFactory CreateFactory(ProbeAuthority authority) =>
        new(new DbContextOptionsBuilder<AppDbContext>()
            .UseNpgsql("Host=localhost;Database=synthetic_maintenance;Username=synthetic").Options, authority);

    private sealed class ProbeAuthority : IFeedbackExportMaintenanceAuthority
    {
        public Func<FeedbackExportMaintenanceAuthorityTarget, FeedbackExportMaintenanceAuthorization?> Decide { get; set; } =
            target => new(target, "synthetic-maintenance");
        public List<FeedbackExportMaintenanceAuthorityTarget> Requests { get; } = [];
        public CancellationTokenSource? CancelOnDecision { get; init; }

        public Task<FeedbackExportMaintenanceAuthorization?> AuthorizeAsync(
            FeedbackExportMaintenanceAuthorityTarget target, CancellationToken token)
        {
            token.ThrowIfCancellationRequested();
            Requests.Add(target);
            CancelOnDecision?.Cancel();
            return Task.FromResult(Decide(target));
        }
    }
}

public sealed partial class FeedbackExportExecutionStorePostgreSqlTests
{
    [PostgreSqlFact]
    public Task MaintenanceCycleUsesExactContextFactoryAuthorityAndRealTenantIsolation() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, _, activity) =>
        {
            var key = await SeedAsync(database, host, activity, Now.AddMinutes(2));
            var clock = new TestClock();
            var token = CancellationToken.None;
            await using var writer = CreateTenantContext(database, key.TenantId);
            var store = new EfFeedbackExportExecutionStore(writer, clock);
            Assert.NotNull(await store.TryQueueAsync(key, token));
            clock.UtcNow = Now.AddMinutes(2);

            var authority = new SyntheticMaintenanceAuthority(key.TenantId, key.RequesterId);
            var factory = new EfFeedbackExportMaintenanceContextFactory(
                new DbContextOptionsBuilder<AppDbContext>().UseNpgsql(database).Options, authority);
            var runner = new EfFeedbackExportMaintenanceTenantPageRunner(factory, clock, new TenantPageNoCleanupStorage());
            var policy = new FeedbackExportMaintenanceCyclePolicy(key.TenantId, 3, 1, 1, 1, 2);
            var cycle = new FeedbackExportMaintenanceCycle(policy, runner);

            Assert.Null(await factory.TryOpenTenantAsync(Guid.NewGuid(), token));
            Assert.Null(await factory.TryOpenRequesterAsync(new(key.TenantId, Guid.NewGuid(), 3), token));
            Assert.Null(await factory.TryOpenRequesterAsync(new(key.TenantId, key.RequesterId, 4), token));

            authority.RequesterAllowed = false;
            var denied = await cycle.RunAsync(token);
            Assert.True(denied.SweepCompleted);
            Assert.Equal(1, denied.UnavailableScopes);
            Assert.Equal(SurveyFeedbackExportExecutionState.Queued,
                Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(key, token)).State);

            authority.RequesterAllowed = true;
            var completed = await cycle.RunAsync(token);
            Assert.True(completed.SweepCompleted);
            Assert.Equal(0, completed.UnavailableScopes);
            Assert.Equal(1, completed.ObservedScopes);
            Assert.Equal(SurveyFeedbackExportExecutionState.Expired,
                Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(key, token)).State);

            await using var reader = Assert.IsType<AppDbContext>(await factory.TryOpenTenantAsync(key.TenantId, token));
            Assert.True(await reader.Set<SurveyFeedbackExportRequest>().AnyAsync(row => row.Id == key.ExportRequestId, token));
            Assert.All(await reader.Set<SurveyFeedbackExportRequest>().Select(row => row.TenantId).Distinct()
                .ToListAsync(token), tenant => Assert.Equal(key.TenantId, tenant));

            // A separate synthetic authority for another tenant must not
            // expose this tenant's real persisted export request.
            var otherTenant = Guid.NewGuid();
            var otherFactory = new EfFeedbackExportMaintenanceContextFactory(
                new DbContextOptionsBuilder<AppDbContext>().UseNpgsql(database).Options,
                new SyntheticMaintenanceAuthority(otherTenant, key.RequesterId));
            await using var otherReader = Assert.IsType<AppDbContext>(
                await otherFactory.TryOpenTenantAsync(otherTenant, token));
            Assert.False(await otherReader.Set<SurveyFeedbackExportRequest>()
                .AnyAsync(row => row.Id == key.ExportRequestId, token));
        });

    private sealed class SyntheticMaintenanceAuthority(Guid tenant, Guid requester) : IFeedbackExportMaintenanceAuthority
    {
        public bool RequesterAllowed { get; set; } = true;

        public Task<FeedbackExportMaintenanceAuthorization?> AuthorizeAsync(
            FeedbackExportMaintenanceAuthorityTarget target, CancellationToken token)
        {
            token.ThrowIfCancellationRequested();
            var allowed = target.TenantId == tenant &&
                (target.RequesterId is null && target.MaximumAttempts is null ||
                 RequesterAllowed && target.RequesterId == requester && target.MaximumAttempts == 3);
            return Task.FromResult(allowed
                ? new FeedbackExportMaintenanceAuthorization(target, "synthetic-maintenance")
                : null);
        }
    }
}
