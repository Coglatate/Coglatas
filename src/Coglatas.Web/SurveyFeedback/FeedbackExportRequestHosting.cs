using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Infrastructure.Persistence.SurveyFeedback;

namespace Coglatas.Web.SurveyFeedback;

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
            typeof(FeedbackExportSessionWorkRunner)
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
}
