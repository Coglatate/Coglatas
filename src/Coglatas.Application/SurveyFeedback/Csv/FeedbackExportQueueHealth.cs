namespace Coglatas.Application.SurveyFeedback.Csv;

/// <summary>
/// A scoped, observational partition of enrolled export checkpoints. Eligibility
/// is based only on persisted scheduling state, not source or session authority.
/// A Ready count does not attest to artifact integrity or authorize delivery.
/// </summary>
public readonly record struct FeedbackExportQueueHealth(
    long TotalCount,
    long QueuedEligibleCount,
    long RecoveryEligibleCount,
    long LiveBuildingCount,
    long ReadyCount,
    long ExpiryDueCount,
    long AttemptsExhaustedCount,
    long FutureTransitionCount,
    long TerminalCount);

/// <summary>
/// Inactive maintenance read. The caller must establish authority for the
/// tenant and requester. No identities, source data, or artifact data are returned.
/// An absent or invalid scope returns an empty observation, not an authority result.
/// </summary>
public interface IFeedbackExportQueueHealth
{
    Task<FeedbackExportQueueHealth> ReadAsync(Guid tenantId, Guid requesterId,
        int maximumAttempts, CancellationToken cancellationToken);
}
