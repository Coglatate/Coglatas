namespace Coglatas.Application.SurveyFeedback.Csv;

/// <summary>
/// Mutation boundary for a requester that the caller has authorized for
/// the current export source. The caller must supply a fresh check of the
/// session and export policy, using the locked checkpoint's mode, after locking
/// and before committing cancellation.
/// </summary>
public interface IFeedbackExportStoredMutationBoundary
{
    public const string CancellationAuditAction = "SurveyFeedbackStoredExportCancelled";

    Task<FeedbackExportCancellationReceipt?> CancelAsync(FeedbackExportExecutionKey key,
        FeedbackExportScope scope, Func<string, CancellationToken, Task<bool>> authorizeCurrentAsync,
        CancellationToken cancellationToken);
}

public sealed record FeedbackExportCancellationReceipt(Guid ExportRequestId, long VersionNo, int AttemptCount);
