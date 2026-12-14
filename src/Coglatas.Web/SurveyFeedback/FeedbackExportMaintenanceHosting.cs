using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Infrastructure.Persistence.SurveyFeedback;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Web.SurveyFeedback;

/// <summary>
/// Explicit, opt-in host composition for one tenant's maintenance worker.
/// The caller must register its independently approved authority evaluator,
/// trusted claim-storage provider and clock, and supply dedicated database
/// options. Calling this method is not a production approval or an authority
/// provider. No application startup path calls it by default.
/// </summary>
public static class FeedbackExportMaintenanceHosting
{
    public static IServiceCollection Add(IServiceCollection services,
        FeedbackExportMaintenanceCyclePolicy policy, DbContextOptions<AppDbContext> databaseOptions,
        TimeSpan interval, TimeProvider timeProvider, bool recordOperationalMetrics = false)
    {
        ArgumentNullException.ThrowIfNull(services);
        ArgumentNullException.ThrowIfNull(policy);
        ArgumentNullException.ThrowIfNull(databaseOptions);
        ArgumentNullException.ThrowIfNull(timeProvider);
        if (policy.TenantId == Guid.Empty)
            throw new ArgumentException("Maintenance hosting requires an explicit tenant.", nameof(policy));
        ArgumentOutOfRangeException.ThrowIfLessThan(policy.MaximumAttempts, 1);
        ValidateLimit(policy.ScopeLimit);
        ValidateLimit(policy.ReconciliationLimit);
        ValidateLimit(policy.CleanupLimit);
        ValidateLimit(policy.PagesPerCycle);
        ArgumentOutOfRangeException.ThrowIfLessThan(interval, TimeSpan.FromSeconds(1));
        ArgumentOutOfRangeException.ThrowIfGreaterThan(interval, TimeSpan.FromDays(1));

        // The first composition is explicit and must not be silently
        // overwritten by a second policy or another worker registration.
        if (services.Any(item => item.ServiceType == typeof(Registration) ||
            (item.ServiceType == typeof(IHostedService) &&
             !item.IsKeyedService && item.ImplementationType == typeof(FeedbackExportMaintenanceWorker))))
            throw new InvalidOperationException("The maintenance worker is already registered.");

        RequireSingle<IFeedbackExportMaintenanceAuthority>(services);
        RequireSingle<IFeedbackExportClaimStorage>(services);
        RequireSingle<IClock>(services);
        if (recordOperationalMetrics && services.Any(item =>
                item.ServiceType == typeof(FeedbackExportOperationalMetrics) && !item.IsKeyedService))
            throw new InvalidOperationException("Maintenance metrics must have a single explicit host owner.");

        var countBeforeRegistration = services.Count;
        services.AddHostedService<FeedbackExportMaintenanceWorker>(provider =>
        {
            var settings = provider.GetRequiredService<Registration>();
            var pages = new ScopedPageRunner(provider.GetRequiredService<IServiceScopeFactory>(),
                settings.DatabaseOptions);
            var metrics = settings.RecordOperationalMetrics
                ? provider.GetRequiredService<FeedbackExportOperationalMetrics>()
                : null;
            return new FeedbackExportMaintenanceWorker(new FeedbackExportMaintenanceCycle(settings.Policy, pages, metrics),
                settings.Interval, settings.TimeProvider);
        });
        if (services.Count != countBeforeRegistration + 1)
            throw new InvalidOperationException("The maintenance worker is already registered.");
        if (recordOperationalMetrics)
            services.AddSingleton<FeedbackExportOperationalMetrics>();
        services.AddSingleton(new Registration(policy, databaseOptions, interval, timeProvider, recordOperationalMetrics));
        return services;
    }

    private static void ValidateLimit(int value)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(value, 1);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(value, 100);
    }

    private static void RequireSingle<T>(IServiceCollection services) where T : class
    {
        if (services.Count(item => item.ServiceType == typeof(T) && !item.IsKeyedService) != 1)
            throw new InvalidOperationException("Maintenance hosting requires exactly one explicit dependency: " + typeof(T).Name);
    }

    private sealed record Registration(FeedbackExportMaintenanceCyclePolicy Policy,
        DbContextOptions<AppDbContext> DatabaseOptions, TimeSpan Interval, TimeProvider TimeProvider,
        bool RecordOperationalMetrics);

    private sealed class ScopedPageRunner(IServiceScopeFactory scopes, DbContextOptions<AppDbContext> options)
        : IFeedbackExportMaintenanceTenantPageRunner
    {
        public async Task<FeedbackExportMaintenanceDispatchResult?> TryRunPageAsync(
            FeedbackExportMaintenanceCyclePolicy policy, FeedbackExportMaintenanceDispatchPosition? after,
            CancellationToken token)
        {
            token.ThrowIfCancellationRequested();

            // A singleton hosted service must not capture scoped authority,
            // clock or storage services from the root provider. Resolve a
            // fresh scope for each page, including continuation pages.
            await using var scope = scopes.CreateAsyncScope();
            var provider = scope.ServiceProvider;
            var authority = provider.GetServices<IFeedbackExportMaintenanceAuthority>().Single();
            var clock = provider.GetServices<IClock>().Single();
            var storage = provider.GetServices<IFeedbackExportClaimStorage>().Single();
            token.ThrowIfCancellationRequested();

            var contexts = new EfFeedbackExportMaintenanceContextFactory(options, authority);
            var runner = new EfFeedbackExportMaintenanceTenantPageRunner(contexts, clock, storage);
            var result = await runner.TryRunPageAsync(policy, after, token);
            token.ThrowIfCancellationRequested();
            // Scope disposal completes before the cycle receives the receipt.
            return result;
        }
    }
}
