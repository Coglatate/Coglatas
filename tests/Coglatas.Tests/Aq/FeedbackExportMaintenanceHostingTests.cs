using Coglatas.Application.Common;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Infrastructure.Persistence.SurveyFeedback;
using Coglatas.Tests.PostgreSql;
using Coglatas.Web.SurveyFeedback;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;

namespace Coglatas.Tests.Aq;

public sealed class FeedbackExportMaintenanceHostingTests
{
    private static readonly Guid Tenant = Guid.NewGuid();
    private static readonly FeedbackExportMaintenanceCyclePolicy Policy = new(Tenant, 3, 2, 2, 2, 1);
    private static readonly TimeSpan Interval = TimeSpan.FromDays(1);

    [Fact]
    public void RegistrationRequiresExplicitDependenciesAndRejectsInvalidOrRepeatedComposition()
    {
        var services = new ServiceCollection();
        var options = CreateOptions();
        Assert.Throws<InvalidOperationException>(() =>
            FeedbackExportMaintenanceHosting.Add(services, Policy, options, Interval, TimeProvider.System));
        Assert.Empty(services);

        var probe = new LifecycleProbe(false);
        AddDependencies(services, probe);
        var count = services.Count;
        Assert.Throws<ArgumentException>(() => FeedbackExportMaintenanceHosting.Add(
            services, Policy with { TenantId = Guid.Empty }, options, Interval, TimeProvider.System));
        Assert.Throws<ArgumentOutOfRangeException>(() => FeedbackExportMaintenanceHosting.Add(
            services, Policy with { PagesPerCycle = 0 }, options, Interval, TimeProvider.System));
        Assert.Throws<ArgumentOutOfRangeException>(() => FeedbackExportMaintenanceHosting.Add(
            services, Policy, options, TimeSpan.Zero, TimeProvider.System));
        Assert.Equal(count, services.Count);

        Assert.Same(services, FeedbackExportMaintenanceHosting.Add(
            services, Policy, options, Interval, TimeProvider.System));
        var registered = services.Count;
        Assert.Throws<InvalidOperationException>(() => FeedbackExportMaintenanceHosting.Add(
            services, Policy, options, Interval, TimeProvider.System));
        Assert.Equal(registered, services.Count);
        Assert.Single(services, item => item.ServiceType == typeof(IHostedService));
    }

    [Fact]
    public async Task OperationalMetricsRequireExplicitOptInAndHaveOneHostOwner()
    {
        var withoutMetrics = new ServiceCollection();
        AddDependencies(withoutMetrics, new LifecycleProbe(false));
        FeedbackExportMaintenanceHosting.Add(withoutMetrics, Policy, CreateOptions(), Interval, TimeProvider.System);
        Assert.DoesNotContain(withoutMetrics, item => item.ServiceType == typeof(FeedbackExportOperationalMetrics));

        var services = new ServiceCollection();
        var probe = new LifecycleProbe(false);
        AddDependencies(services, probe);
        FeedbackExportMaintenanceHosting.Add(services, Policy, CreateOptions(), Interval, TimeProvider.System,
            recordOperationalMetrics: true);
        Assert.Single(services, item => item.ServiceType == typeof(FeedbackExportOperationalMetrics));
        await using var provider = services.BuildServiceProvider(new ServiceProviderOptions
        {
            ValidateScopes = true,
            ValidateOnBuild = true
        });
        Assert.IsType<FeedbackExportMaintenanceWorker>(Assert.Single(provider.GetServices<IHostedService>()));
        Assert.Same(provider.GetRequiredService<FeedbackExportOperationalMetrics>(),
            provider.GetRequiredService<FeedbackExportOperationalMetrics>());
        Assert.False(probe.Entered.Task.IsCompleted);

        var ambiguous = new ServiceCollection();
        AddDependencies(ambiguous, new LifecycleProbe(false));
        ambiguous.AddSingleton<FeedbackExportOperationalMetrics>();
        var count = ambiguous.Count;
        Assert.Throws<InvalidOperationException>(() => FeedbackExportMaintenanceHosting.Add(
            ambiguous, Policy, CreateOptions(), Interval, TimeProvider.System, recordOperationalMetrics: true));
        Assert.Equal(count, ambiguous.Count);
        Assert.DoesNotContain(ambiguous, item => item.ServiceType == typeof(IHostedService));
    }

    [Fact]
    public void RejectsAmbiguousAuthorityRegistrationBeforeAddingWorker()
    {
        var services = new ServiceCollection();
        var probe = new LifecycleProbe(false);
        AddDependencies(services, probe);
        services.AddScoped<IFeedbackExportMaintenanceAuthority>(_ => new ScopedAuthority(probe));
        var count = services.Count;
        Assert.Throws<InvalidOperationException>(() => FeedbackExportMaintenanceHosting.Add(
            services, Policy, CreateOptions(), Interval, TimeProvider.System));
        Assert.Equal(count, services.Count);
        Assert.DoesNotContain(services, item => item.ServiceType == typeof(IHostedService));
    }

    [Fact]
    public void RejectsAnExistingHostedServiceFactoryWithoutAddingAnotherPolicy()
    {
        var services = new ServiceCollection();
        AddDependencies(services, new LifecycleProbe(false));
        services.AddHostedService<FeedbackExportMaintenanceWorker>(_ =>
            throw new InvalidOperationException("The preexisting factory must not be resolved during registration."));
        var count = services.Count;
        Assert.Throws<InvalidOperationException>(() => FeedbackExportMaintenanceHosting.Add(
            services, Policy, CreateOptions(), Interval, TimeProvider.System));
        Assert.Equal(count, services.Count);
        Assert.Single(services, item => item.ServiceType == typeof(IHostedService));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task HostedWorkerDisposesScopedDependenciesAfterDenialOrCancellation(bool block)
    {
        var services = new ServiceCollection();
        var probe = new LifecycleProbe(block);
        AddDependencies(services, probe);
        FeedbackExportMaintenanceHosting.Add(services, Policy, CreateOptions(), Interval, TimeProvider.System);
        await using var provider = services.BuildServiceProvider(new ServiceProviderOptions
        {
            ValidateScopes = true,
            ValidateOnBuild = true
        });
        var worker = Assert.IsType<FeedbackExportMaintenanceWorker>(
            Assert.Single(provider.GetServices<IHostedService>()));
        Assert.False(probe.Entered.Task.IsCompleted);

        await worker.StartAsync(CancellationToken.None);
        try
        {
            await probe.Entered.Task.WaitAsync(TimeSpan.FromSeconds(10));
            if (block)
                Assert.False(probe.AuthorityDisposed.Task.IsCompleted);
            else
                await probe.AuthorityDisposed.Task.WaitAsync(TimeSpan.FromSeconds(10));
        }
        finally
        {
            using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(10));
            await worker.StopAsync(stop.Token);
        }

        Assert.True(probe.AuthorityDisposed.Task.IsCompletedSuccessfully);
        Assert.True(probe.StorageDisposed.Task.IsCompletedSuccessfully);
        Assert.Equal(1, probe.Calls);
        Assert.Equal(new FeedbackExportMaintenanceAuthorityTarget(Tenant, null, null), probe.LastTarget);
    }

    private static DbContextOptions<AppDbContext> CreateOptions() =>
        new DbContextOptionsBuilder<AppDbContext>()
            .UseNpgsql("Host=localhost;Database=synthetic_maintenance;Username=synthetic").Options;

    private static void AddDependencies(IServiceCollection services, LifecycleProbe probe)
    {
        services.AddScoped<IFeedbackExportMaintenanceAuthority>(_ => new ScopedAuthority(probe));
        services.AddScoped<IFeedbackExportClaimStorage>(_ => new ScopedStorage(probe));
        services.AddSingleton<IClock>(new FixedClock());
    }

    private sealed class FixedClock : IClock
    {
        public DateTimeOffset UtcNow => DateTimeOffset.UnixEpoch;
    }

    private sealed class LifecycleProbe(bool block)
    {
        public bool Block { get; } = block;
        public TaskCompletionSource Entered { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource AuthorityDisposed { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource StorageDisposed { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public int Calls { get; set; }
        public FeedbackExportMaintenanceAuthorityTarget LastTarget { get; set; }
    }

    private sealed class ScopedAuthority(LifecycleProbe probe)
        : IFeedbackExportMaintenanceAuthority, IAsyncDisposable
    {
        public async Task<FeedbackExportMaintenanceAuthorization?> AuthorizeAsync(
            FeedbackExportMaintenanceAuthorityTarget target, CancellationToken token)
        {
            token.ThrowIfCancellationRequested();
            probe.LastTarget = target;
            probe.Calls++;
            probe.Entered.TrySetResult();
            if (probe.Block)
                await Task.Delay(Timeout.InfiniteTimeSpan, token);
            return null;
        }

        public ValueTask DisposeAsync()
        {
            probe.AuthorityDisposed.TrySetResult();
            return ValueTask.CompletedTask;
        }
    }

    private sealed class ScopedStorage(LifecycleProbe probe) : IFeedbackExportClaimStorage, IAsyncDisposable
    {
        public Task<Result> SealAndDeleteAsync(FeedbackExportExecutionKey key, Guid claimToken,
            IReadOnlyList<SurveyFeedbackExportArtifactManifest> artifacts, CancellationToken cancellationToken) =>
            throw new InvalidOperationException("Denied authority must not reach storage.");

        public ValueTask DisposeAsync()
        {
            probe.StorageDisposed.TrySetResult();
            return ValueTask.CompletedTask;
        }
    }
}

public sealed partial class FeedbackExportExecutionStorePostgreSqlTests
{
    [PostgreSqlFact]
    public Task ExplicitMaintenanceHostingRunsNativeExpiryInAnOwnedServiceScope() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, _, activity) =>
        {
            var key = await SeedAsync(database, host, activity, Now.AddMinutes(2));
            var clock = new TestClock();
            var token = CancellationToken.None;
            await using var writer = CreateTenantContext(database, key.TenantId);
            var store = new EfFeedbackExportExecutionStore(writer, clock);
            Assert.NotNull(await store.TryQueueAsync(key, token));
            clock.UtcNow = Now.AddMinutes(2);

            var probe = new NativeHostingProbe();
            var services = new ServiceCollection();
            services.AddSingleton<IClock>(clock);
            services.AddScoped<IFeedbackExportMaintenanceAuthority>(_ =>
                new NativeHostingAuthority(key.TenantId, key.RequesterId, probe));
            services.AddScoped<IFeedbackExportClaimStorage>(_ => new TenantPageNoCleanupStorage());
            var policy = new FeedbackExportMaintenanceCyclePolicy(key.TenantId, 3, 2, 2, 2, 1);
            FeedbackExportMaintenanceHosting.Add(services, policy,
                new DbContextOptionsBuilder<AppDbContext>().UseNpgsql(database).Options,
                TimeSpan.FromDays(1), TimeProvider.System);

            await using var provider = services.BuildServiceProvider(new ServiceProviderOptions
            {
                ValidateScopes = true,
                ValidateOnBuild = true
            });
            var worker = Assert.IsType<FeedbackExportMaintenanceWorker>(
                Assert.Single(provider.GetServices<IHostedService>()));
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

            Assert.Equal(new FeedbackExportMaintenanceAuthorityTarget[]
            {
                new(key.TenantId, null, null),
                new(key.TenantId, key.RequesterId, 3)
            }, probe.Requests.ToArray());
            Assert.Equal(SurveyFeedbackExportExecutionState.Expired,
                Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(key, token)).State);
        });

    private sealed class NativeHostingProbe
    {
        public List<FeedbackExportMaintenanceAuthorityTarget> Requests { get; } = [];
        public TaskCompletionSource Disposed { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
    }

    private sealed class NativeHostingAuthority(Guid tenant, Guid requester, NativeHostingProbe probe)
        : IFeedbackExportMaintenanceAuthority, IAsyncDisposable
    {
        public Task<FeedbackExportMaintenanceAuthorization?> AuthorizeAsync(
            FeedbackExportMaintenanceAuthorityTarget target, CancellationToken token)
        {
            token.ThrowIfCancellationRequested();
            probe.Requests.Add(target);
            var allowed = target.TenantId == tenant &&
                (target.RequesterId is null && target.MaximumAttempts is null ||
                 target.RequesterId == requester && target.MaximumAttempts == 3);
            return Task.FromResult(allowed
                ? new FeedbackExportMaintenanceAuthorization(target, "synthetic-maintenance-host")
                : null);
        }

        public ValueTask DisposeAsync()
        {
            probe.Disposed.TrySetResult();
            return ValueTask.CompletedTask;
        }
    }
}
