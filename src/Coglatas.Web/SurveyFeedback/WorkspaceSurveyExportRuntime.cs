using Coglatas.Application.Common;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Infrastructure.Files;
using Coglatas.Infrastructure.Persistence.SurveyFeedback;

namespace Coglatas.Web.SurveyFeedback;

/// <summary>Runs durable Workspace exports only on authenticated operator requests.</summary>
public sealed class WorkspaceSurveyExportRuntime(FeedbackCsvService exports, IFeedbackExportEnrollment enrollment,
    IFeedbackExportExecutionStore executions, FeedbackExportStoredGrantIssuer grants,
    FeedbackExportStoredDelivery delivery, FeedbackExportSessionWorkRunner work, IFeedbackExportStoredMutationBoundary mutations)
{
    public Task<Result<FeedbackCsvRequestReceipt>> CreateWorkspaceAsync(Guid formId, Guid versionId, FeedbackCsvRequest request,
        string key, string receiptId, CancellationToken token) =>
        exports.RequestStoredWorkspaceAsync(formId, versionId, request, key, receiptId, enrollment, token);

    public Task<Result<FeedbackCsvHistoryPage>> WorkspaceHistoryAsync(Guid formId, Guid versionId, CancellationToken token) =>
        exports.WorkspaceStoredHistoryAsync(formId, versionId, token);

    public Task<Result<FeedbackCsvStatus>> WorkspaceStatusAsync(Guid formId, Guid id, CancellationToken token) =>
        exports.WorkspaceStoredStatusAsync(formId, id, executions, token);

    public async Task<Result<FeedbackCsvStatus>> RunWorkspaceAsync(Guid formId, Guid id, CancellationToken token)
    {
        var result = await work.RunWorkspaceAsync(formId, id, TimeSpan.FromMinutes(2), 3, token);
        return result.IsSuccess ? await WorkspaceStatusAsync(formId, id, token) : Result<FeedbackCsvStatus>.Failure(result.ErrorDetail!);
    }

    public Task<Result<FeedbackExportCancellationReceipt>> CancelWorkspaceAsync(Guid formId, Guid id, CancellationToken token) =>
        exports.CancelStoredWorkspaceAsync(formId, id, mutations, token);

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

    public static void AddConfigured(IServiceCollection services, IConfiguration configuration)
    {
        var root = configuration["FileStorage:RootPath"];
        if (!OperatingSystem.IsLinux() ||
            !string.Equals(configuration["FileStorage:Provider"], "LocalFileSystem", StringComparison.OrdinalIgnoreCase) ||
            string.IsNullOrWhiteSpace(root) || !Path.IsPathFullyQualified(root))
        {
            throw new InvalidOperationException("Workspace Survey exports require a dedicated directory on trusted local Linux storage.");
        }

        var storageRoot = Path.Combine(root, "durable-workspace-survey-exports");
        LocalFeedbackExportClaimStorage.ValidateRoot(storageRoot);
        Add(services, storageRoot);
    }

    internal static void Add(IServiceCollection services, string storageRoot)
    {
        FeedbackExportRequestHosting.Add(services, storageRoot);
        services.AddScoped<IFeedbackExportEnrollment, EfFeedbackExportEnrollment>();
        services.AddScoped<WorkspaceSurveyExportRuntime>();
    }
}
