namespace Coglatas.Application.SurveyFeedback.Csv;

/// <summary>
/// Inactive mutation boundary for a requester that the caller has authorized for
/// the current presentation. The caller must supply a fresh check of the
/// session and export policy, using the locked checkpoint's mode, after locking
/// and before committing cancellation.
/// </summary>
public interface IFeedbackExportStoredMutationBoundary
{
    public const string CancellationAuditAction = "SurveyFeedbackStoredExportCancelled";

    Task<FeedbackExportCancellationReceipt?> CancelAsync(FeedbackExportExecutionKey key,
        PresentationFeedbackScope scope, Func<string, CancellationToken, Task<bool>> authorizeCurrentAsync,
        CancellationToken cancellationToken);
}

public sealed record FeedbackExportCancellationReceipt(Guid ExportRequestId, long VersionNo, int AttemptCount);
