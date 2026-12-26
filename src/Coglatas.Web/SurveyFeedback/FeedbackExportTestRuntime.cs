using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Infrastructure.Persistence.SurveyFeedback;
using Npgsql;

namespace Coglatas.Web.SurveyFeedback;

/// <summary>
/// Isolated hosted-test registration. The fixture explicitly selects its
/// creation mode and request facade. No default startup or scheduler is registered.
/// </summary>
public static class FeedbackExportTestRuntime
{
    /// <summary>
    /// Opt in from the fixture that owns this temporary database and storage root.
    /// The database must remain exclusive to compatible fixture hosts until dropped.
    /// </summary>
    public static void Add(IServiceCollection services, IHostEnvironment environment,
        IConfiguration configuration, string fixtureRoot,
        FeedbackExportCreationMode creationMode = FeedbackExportCreationMode.Durable)
    {
        if (!Enum.IsDefined(creationMode))
            throw new ArgumentOutOfRangeException(nameof(creationMode));
        const string databasePrefix = "coglatas_taskv1_migration_";
        var database = new NpgsqlConnectionStringBuilder(configuration.GetConnectionString("DefaultConnection")).Database;
        if (!environment.IsEnvironment("Test") || !OperatingSystem.IsLinux() || database is null ||
            !database.StartsWith(databasePrefix, StringComparison.Ordinal) ||
            !Guid.TryParseExact(database.AsSpan(databasePrefix.Length), "N", out _) ||
            !Path.IsPathFullyQualified(fixtureRoot))
        {
            throw new InvalidOperationException("Durable export test composition requires an isolated Linux test fixture.");
        }

        if (services.Any(item => !item.IsKeyedService &&
            (item.ServiceType == typeof(IFeedbackExportEnrollment) ||
             item.ServiceType == typeof(FeedbackExportRequestRuntime))))
            throw new InvalidOperationException("Durable export test enrollment must have one fixture owner.");

        FeedbackExportRequestHosting.Add(services, Path.Combine(fixtureRoot, "durable-feedback-exports"));
        if (creationMode == FeedbackExportCreationMode.Durable)
        {
            services.AddScoped<IFeedbackExportEnrollment, EfFeedbackExportEnrollment>();
            services.AddScoped<WorkspaceSurveyExportRuntime>();
        }
        FeedbackExportRequestHosting.AddRuntime(services, creationMode);
    }
}
