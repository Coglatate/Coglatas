using Coglatas.Application.Common;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;

namespace Coglatas.Web.SurveyFeedback;

/// <summary>
/// Request-bound HTTP facade for a compatible export host.
/// An explicit creation mode controls new enrollment without changing stored routing;
/// this class does not create a worker, principal, or source authority.
/// </summary>
public sealed class FeedbackExportRequestRuntime(FeedbackCsvService exports, IFeedbackExportEnrollment? enrollment,
    IFeedbackExportExecutionStore executions, FeedbackExportStoredGrantIssuer grants,
    FeedbackExportStoredDelivery delivery, IFeedbackExportStoredMutationBoundary mutations)
{
    public Task<Result<FeedbackCsvRequestReceipt>> CreateAsync(Guid id, FeedbackCsvRequest request,
        string? key, string receiptId, CancellationToken token) =>
        enrollment is null
            ? exports.RequestAsync(id, request, key, receiptId, token)
            : exports.RequestStoredAsync(id, request, key, receiptId, enrollment, token);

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
}
