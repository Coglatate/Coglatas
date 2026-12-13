using Coglatas.Application.Common;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Infrastructure.Files;
using Coglatas.Infrastructure.Persistence.SurveyFeedback;
using Microsoft.Extensions.Options;
using Npgsql;

namespace Coglatas.Web.SurveyFeedback;

/// <summary>
/// Isolated hosted-test composition. The production composition root does not
/// register this service, and no fixture registers a scheduler.
/// </summary>
public sealed class FeedbackExportTestRuntime(FeedbackCsvService exports, IFeedbackExportEnrollment enrollment,
    IFeedbackExportExecutionStore executions, FeedbackExportStoredGrantIssuer grants,
    FeedbackExportStoredDelivery delivery, IFeedbackExportStoredMutationBoundary mutations, FeedbackExportSessionWorkRunner work)
{
    public Task<Result<FeedbackCsvRequestReceipt>> CreateAsync(Guid id, FeedbackCsvRequest request,
        string? key, string receiptId, CancellationToken token) =>
        exports.RequestStoredAsync(id, request, key, receiptId, enrollment, token);

    public Task<Result<FeedbackCsvStatus>> StatusAsync(Guid id, CancellationToken token) =>
        RouteAsync(id, key => exports.StoredStatusAsync(key, executions, token), () => exports.StatusAsync(id, token), token);

    public Task<Result<FeedbackCsvGrantResponse>> GrantAsync(Guid id, string? key, string receiptId,
        CancellationToken token) =>
        RouteAsync(id, execution => grants.IssueAsync(execution, key, receiptId, token),
            () => exports.GrantAsync(id, key, receiptId, token), token);

    public Task<Result<FeedbackCsvFile>> DownloadAsync(Guid id, Guid grantId, FeedbackExportFormat format,
        CancellationToken token) =>
        RouteAsync(id, key => delivery.DownloadAsync(key, grantId, ArtifactFormat(format), token),
            () => exports.DownloadAsync(id, grantId, format, token), token);

    public Task<Result<FeedbackExportCancellationReceipt>> CancelAsync(Guid id, CancellationToken token) =>
        exports.CancelStoredAsync(id, mutations, token);

    public Task<Result<FeedbackCsvRequestReceipt>> CreateWorkspaceAsync(Guid formId, Guid versionId, FeedbackCsvRequest request,
        string key, string receiptId, CancellationToken token) =>
        exports.RequestStoredWorkspaceAsync(formId, versionId, request, key, receiptId, enrollment, token);

    public Task<Result<FeedbackCsvStatus>> WorkspaceStatusAsync(Guid formId, Guid id, CancellationToken token) =>
        exports.WorkspaceStoredStatusAsync(formId, id, executions, token);

    public async Task<Result<FeedbackCsvStatus>> RunWorkspaceAsync(Guid formId, Guid id, CancellationToken token)
    {
        var result = await work.RunWorkspaceAsync(formId, id, TimeSpan.FromMinutes(2), 3, token);
        return result.IsSuccess ? await WorkspaceStatusAsync(formId, id, token) : Result<FeedbackCsvStatus>.Failure(result.ErrorDetail!);
    }

    public Task<Result<FeedbackCsvGrantResponse>> GrantWorkspaceAsync(Guid formId, Guid id, string key, string receiptId,
        CancellationToken token) =>
        WorkspaceRouteAsync(formId, id, execution => grants.IssueAsync(execution, key, receiptId, token), token);

    public Task<Result<FeedbackCsvFile>> DownloadWorkspaceAsync(Guid formId, Guid id, Guid grantId, CancellationToken token) =>
        WorkspaceRouteAsync(formId, id, key => delivery.DownloadAsync(key, grantId, SurveyFeedbackExportArtifactFormat.Csv, token), token);

    private async Task<Result<T>> WorkspaceRouteAsync<T>(Guid formId, Guid id,
        Func<FeedbackExportExecutionKey, Task<Result<T>>> action, CancellationToken token)
    {
        var key = await exports.FindWorkspaceStoredKeyAsync(formId, id, token);
        return key.IsSuccess ? await action(key.Value!) : Result<T>.Failure(key.ErrorDetail!);
    }

    private async Task<Result<T>> RouteAsync<T>(Guid id, Func<FeedbackExportExecutionKey, Task<Result<T>>> stored,
        Func<Task<Result<T>>> legacy, CancellationToken token)
    {
        var key = await exports.FindStoredKeyAsync(id, token);
        if (!key.IsSuccess)
            return Result<T>.Failure(key.ErrorDetail!);
        return key.Value is { } execution ? await stored(execution) : await legacy();
    }

    private static SurveyFeedbackExportArtifactFormat ArtifactFormat(FeedbackExportFormat format) => format switch
    {
        FeedbackExportFormat.Json => SurveyFeedbackExportArtifactFormat.Json,
        FeedbackExportFormat.Xlsx => SurveyFeedbackExportArtifactFormat.Xlsx,
        FeedbackExportFormat.Pdf => SurveyFeedbackExportArtifactFormat.Pdf,
        FeedbackExportFormat.Csv => SurveyFeedbackExportArtifactFormat.Csv,
        _ => throw new ArgumentOutOfRangeException(nameof(format))
    };

    /// <summary>
    /// Opt in from the fixture that owns this temporary database and storage root.
    /// The database must remain exclusive to compatible fixture hosts until dropped.
    /// </summary>
    public static void Add(IServiceCollection services, IHostEnvironment environment,
        IConfiguration configuration, string fixtureRoot)
    {
        const string databasePrefix = "coglatas_taskv1_migration_";
        var database = new NpgsqlConnectionStringBuilder(configuration.GetConnectionString("DefaultConnection")).Database;
        if (!environment.IsEnvironment("Test") || !OperatingSystem.IsLinux() || database is null ||
            !database.StartsWith(databasePrefix, StringComparison.Ordinal) ||
            !Guid.TryParseExact(database.AsSpan(databasePrefix.Length), "N", out _) ||
            !Path.IsPathFullyQualified(fixtureRoot))
        {
            throw new InvalidOperationException("Durable export test composition requires an isolated Linux test fixture.");
        }

        var storageOptions = Options.Create(new FileStorageOptions
        {
            RootPath = Path.Combine(fixtureRoot, "durable-feedback-exports")
        });
        services.AddScoped<LocalFeedbackExportClaimStorage>(_ => new LocalFeedbackExportClaimStorage(storageOptions));
        services.AddScoped(provider => new FeedbackExportArtifactStorage(
            provider.GetRequiredService<LocalFeedbackExportClaimStorage>(), provider.GetRequiredService<IClock>()));
        services.AddScoped<IFeedbackExportEnrollment, EfFeedbackExportEnrollment>();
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
        services.AddScoped<FeedbackExportTestRuntime>();
    }
}
