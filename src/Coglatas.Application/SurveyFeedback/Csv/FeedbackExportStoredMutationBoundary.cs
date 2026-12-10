namespace Coglatas.Application.SurveyFeedback.Csv;

/// <summary>
/// Inactive mutation boundary for a requester that the caller has authorized for
/// the current presentation. The caller must evaluate session and export policy.
/// </summary>
public interface IFeedbackExportStoredMutationBoundary
{
    public const string CancellationAuditAction = "SurveyFeedbackStoredExportCancelled";

    Task<FeedbackExportCancellationReceipt?> CancelAsync(FeedbackExportExecutionKey key,
        PresentationFeedbackScope scope, CancellationToken cancellationToken);
}

public sealed record FeedbackExportCancellationReceipt(Guid ExportRequestId, long VersionNo, int AttemptCount);
