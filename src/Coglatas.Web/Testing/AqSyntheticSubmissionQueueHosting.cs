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
        if (services.Any(item => !item.IsKeyedService && item.ServiceType == typeof(IAqSyntheticSubmissionQueue)))
            throw new InvalidOperationException("The synthetic submission queue must have one explicit host owner.");

        if (BrowserSmokeTestBoundary.IsEnabled(environmentName, browserSmokeSeedEnabled) &&
            configuration.GetValue<bool>("AQ:SyntheticSubmissionQueue"))
            services.AddSingleton<IAqSyntheticSubmissionQueue, AqSyntheticSubmissionQueue>();

        return services;
    }
}
