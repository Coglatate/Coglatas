using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Infrastructure.Files;
using Microsoft.Extensions.Options;

namespace Coglatas.Web.SurveyFeedback;

/// <summary>
/// Explicit single-host local storage composition for durable feedback exports.
/// The caller must provide a trusted, dedicated root shared by every compatible
/// writer, reader and cleanup process. Registration does not qualify a mount,
/// approve deployment topology, or activate export enrollment.
/// </summary>
public static class FeedbackExportLocalStorageHosting
{
    public static IServiceCollection Add(IServiceCollection services, string dedicatedRootPath)
    {
        ArgumentNullException.ThrowIfNull(services);
        ArgumentException.ThrowIfNullOrWhiteSpace(dedicatedRootPath);
        if (!Path.IsPathFullyQualified(dedicatedRootPath))
            throw new ArgumentException("A dedicated absolute export storage root is required.", nameof(dedicatedRootPath));

        var root = Path.TrimEndingDirectorySeparator(Path.GetFullPath(dedicatedRootPath));
        if (string.Equals(root, Path.GetPathRoot(root), StringComparison.Ordinal))
            throw new ArgumentException("The export storage root must not be a filesystem root.", nameof(dedicatedRootPath));

        if (services.Any(item => !item.IsKeyedService &&
            (item.ServiceType == typeof(LocalFeedbackExportClaimStorage) ||
             item.ServiceType == typeof(IFeedbackExportClaimStorage) ||
             item.ServiceType == typeof(FeedbackExportArtifactStorage))))
            throw new InvalidOperationException("Durable export storage must have one explicit host binding.");

        // Both staging and verified reads use the same adapter as claim
        // cleanup. Do not replace the general-purpose IFileStorageService
        // registration or resolve its mutable application storage options.
        var adapter = new LocalFeedbackExportClaimStorage(Options.Create(new FileStorageOptions
        {
            RootPath = root,
            Provider = "LocalFileSystem"
        }));
        services.AddSingleton(adapter);
        services.AddSingleton<IFeedbackExportClaimStorage>(provider =>
            provider.GetRequiredService<LocalFeedbackExportClaimStorage>());
        services.AddScoped(provider => new FeedbackExportArtifactStorage(
            provider.GetRequiredService<LocalFeedbackExportClaimStorage>(),
            provider.GetRequiredService<IClock>()));
        return services;
    }
}
