using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Infrastructure.Persistence.SurveyFeedback;

namespace Coglatas.Web.SurveyFeedback;

public enum FeedbackExportCreationMode
{
    Legacy,
    Durable
}

/// <summary>
/// Explicit host composition for request-bound durable export execution and
/// delivery. The host supplies its existing authenticated request services,
/// tenant-bound database context and an approved dedicated storage root.
/// This registers neither enrollment nor a public route or hosted worker.
/// </summary>
public static class FeedbackExportRequestHosting
{
    public static IServiceCollection Add(IServiceCollection services, string dedicatedRootPath)
    {
        ArgumentNullException.ThrowIfNull(services);

        // Reject competing unkeyed registrations before changing the collection.
        // Each work attempt and delivery must resolve the same explicit boundary.
        Type[] owned =
        [
            typeof(IFeedbackExportWorkSource),
            typeof(IFeedbackExportExecutionStore),
            typeof(IFeedbackExportReservationStore),
            typeof(IFeedbackExportStoredGrantBoundary),
            typeof(IFeedbackExportStoredDeliveryBoundary),
            typeof(IFeedbackExportStoredMutationBoundary),
            typeof(FeedbackExportStoredGrantIssuer),
            typeof(FeedbackExportStoredDelivery),
            typeof(FeedbackExportArtifactRenderer),
            typeof(FeedbackExportWorkExecutor),
            typeof(FeedbackExportSessionWorkRunner),
            typeof(IFeedbackExportRequestObservations)
        ];
        if (services.Any(item => !item.IsKeyedService && owned.Contains(item.ServiceType)))
            throw new InvalidOperationException("Durable export request services must have one explicit host binding.");

        // Storage registration performs its own root and duplicate validation
        // before modifying the collection. It never replaces ordinary file storage.
        FeedbackExportLocalStorageHosting.Add(services, dedicatedRootPath);
        services.AddScoped<IFeedbackExportWorkSource>(provider => provider.GetRequiredService<FeedbackCsvService>());
        services.AddScoped<IFeedbackExportExecutionStore, EfFeedbackExportExecutionStore>();
        services.AddScoped<IFeedbackExportReservationStore, EfFeedbackExportReservationStore>();
        services.AddScoped<IFeedbackExportStoredGrantBoundary, EfFeedbackExportStoredGrantBoundary>();
        services.AddScoped<IFeedbackExportStoredDeliveryBoundary, EfFeedbackExportStoredDeliveryBoundary>();
        services.AddScoped<IFeedbackExportStoredMutationBoundary, EfFeedbackExportStoredMutationBoundary>();
        services.AddScoped<FeedbackExportStoredGrantIssuer>();
        services.AddScoped<FeedbackExportStoredDelivery>();
        services.AddScoped<FeedbackExportArtifactRenderer>();
        services.AddScoped<FeedbackExportWorkExecutor>();
        services.AddScoped<FeedbackExportSessionWorkRunner>();
        return services;
    }

    /// <summary>
    /// Explicitly connect the request runner to a single host-owned meter.
    /// Register the request composition and approved singleton meter first.
    /// Maintenance-only metric registration does not implicitly observe requests.
    /// </summary>
    public static IServiceCollection AddObservations(IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);
        var runners = services.Where(item => !item.IsKeyedService &&
            item.ServiceType == typeof(FeedbackExportSessionWorkRunner)).ToArray();
        var meters = services.Where(item => !item.IsKeyedService &&
            item.ServiceType == typeof(FeedbackExportOperationalMetrics)).ToArray();
        if (runners.Length != 1 || runners[0].Lifetime != ServiceLifetime.Scoped ||
            meters.Length != 1 || meters[0].Lifetime != ServiceLifetime.Singleton ||
            services.Any(item => !item.IsKeyedService &&
                item.ServiceType == typeof(IFeedbackExportRequestObservations)))
            throw new InvalidOperationException("Request observation requires one scoped runner, one host-owned meter and no competing observer.");

        services.AddSingleton<IFeedbackExportRequestObservations>(provider =>
            new FeedbackExportRequestObservations(provider.GetServices<FeedbackExportOperationalMetrics>().Single()));
        return services;
    }

    /// <summary>
    /// Register the compatible HTTP facade independently of new enrollment.
    /// Legacy mode still serves stored requests. Durable mode requires an
    /// explicit enrollment adapter. Missing or ambiguous bindings never
    /// silently change the requested mode.
    /// </summary>
    public static IServiceCollection AddRuntime(IServiceCollection services, FeedbackExportCreationMode creationMode)
    {
        ArgumentNullException.ThrowIfNull(services);
        if (!Enum.IsDefined(creationMode))
            throw new ArgumentOutOfRangeException(nameof(creationMode));
        if (services.Any(item => !item.IsKeyedService && item.ServiceType == typeof(FeedbackExportRequestRuntime)))
            throw new InvalidOperationException("The export request runtime already has an explicit host owner.");

        var requiredEnrollments = creationMode == FeedbackExportCreationMode.Durable ? 1 : 0;
        if (services.Count(item => !item.IsKeyedService && item.ServiceType == typeof(IFeedbackExportEnrollment)) != requiredEnrollments)
            throw new InvalidOperationException("The export enrollment binding does not match the explicit creation mode.");

        services.AddScoped(provider =>
        {
            var enrollments = provider.GetServices<IFeedbackExportEnrollment>().ToArray();
            if (enrollments.Length != requiredEnrollments)
                throw new InvalidOperationException("The export enrollment binding changed after registration.");

            return new FeedbackExportRequestRuntime(
                provider.GetRequiredService<FeedbackCsvService>(), enrollments.SingleOrDefault(),
                provider.GetRequiredService<IFeedbackExportExecutionStore>(),
                provider.GetRequiredService<FeedbackExportStoredGrantIssuer>(),
                provider.GetRequiredService<FeedbackExportStoredDelivery>(),
                provider.GetRequiredService<IFeedbackExportStoredMutationBoundary>());
        });
        return services;
    }
}
