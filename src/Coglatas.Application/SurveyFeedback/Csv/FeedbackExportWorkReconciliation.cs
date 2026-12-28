namespace Coglatas.Application.SurveyFeedback.Csv;

public readonly record struct FeedbackExportReconciliationResult(
    int SelectedCount, int ExpiredCount, int ExhaustedCount);

/// <summary>
/// Inactive checkpoint maintenance in an explicit tenant and requester scope.
/// A future caller supplies the retry policy and authority to run maintenance.
/// This boundary carries no authority to read a source snapshot or artifact.
/// </summary>
public interface IFeedbackExportWorkReconciliation
{
    Task<FeedbackExportReconciliationResult> ReconcileAsync(Guid tenantId, Guid requesterId,
        int maximumAttempts, int limit, CancellationToken cancellationToken);
}
