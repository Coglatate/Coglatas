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
}
