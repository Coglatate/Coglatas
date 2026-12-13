using Coglatas.Infrastructure.Persistence;

namespace Coglatas.Web.Testing;

/// <summary>
/// Test-only DI composition for the isolated submission-queue treatment.
/// Keep the ordinary admission path when either fixture gate is disabled.
/// No production registration or performance acceptance is implied.
/// </summary>
public static class AqSyntheticSubmissionQueueHosting
{
    public static IServiceCollection AddIfEnabled(IServiceCollection services, string environmentName,
        bool browserSmokeSeedEnabled, IConfiguration configuration)
    {
        ArgumentNullException.ThrowIfNull(services);
        ArgumentNullException.ThrowIfNull(configuration);
        if (services.Any(item => !item.IsKeyedService &&
            (item.ServiceType == typeof(IAqSyntheticSubmissionQueue) ||
             item.ServiceType == typeof(IAqSyntheticSubmissionRouteObserver))))
            throw new InvalidOperationException("The synthetic submission diagnostics must have one explicit host owner.");

        if (!BrowserSmokeTestBoundary.IsEnabled(environmentName, browserSmokeSeedEnabled))
            return services;

        // Resolve both flags before changing DI. Observation is independent of
        // the queue flag and can be identical in both comparison arms.
        var queue = configuration.GetValue<bool>("AQ:SyntheticSubmissionQueue");
        var observe = configuration.GetValue<bool>("AQ:SyntheticSubmissionRouteObservation");
        if (queue)
            services.AddSingleton<IAqSyntheticSubmissionQueue, AqSyntheticSubmissionQueue>();
        if (observe)
            services.AddSingleton<IAqSyntheticSubmissionRouteObserver, AqSyntheticSubmissionRouteMetrics>();

        return services;
    }

    /// <summary>
    /// Observe the actual resolved registration before accepting traffic.
    /// This is a Test-fixture diagnostic, not a runtime activation switch.
    /// </summary>
    public static void ObserveRegistration(IServiceProvider provider, string environmentName,
        bool browserSmokeSeedEnabled, IConfiguration configuration)
    {
        ArgumentNullException.ThrowIfNull(provider);
        ArgumentNullException.ThrowIfNull(configuration);
        if (!BrowserSmokeTestBoundary.IsEnabled(environmentName, browserSmokeSeedEnabled) ||
            !configuration.GetValue<bool>("AQ:SyntheticSubmissionRouteObservation"))
            return;

        var enabled = configuration.GetValue<bool>("AQ:SyntheticSubmissionQueue");
        var queues = provider.GetServices<IAqSyntheticSubmissionQueue>().ToArray();
        var observers = provider.GetServices<IAqSyntheticSubmissionRouteObserver>().ToArray();
        if (queues.Length != (enabled ? 1 : 0) ||
            queues.Any(queue => queue is not AqSyntheticSubmissionQueue) ||
            observers.Length != 1 || observers[0] is not AqSyntheticSubmissionRouteMetrics metrics)
            throw new InvalidOperationException("The resolved synthetic admission registration differs from the effective configuration.");

        metrics.RecordRegistration(enabled, queues.Length == 1);
    }
}
