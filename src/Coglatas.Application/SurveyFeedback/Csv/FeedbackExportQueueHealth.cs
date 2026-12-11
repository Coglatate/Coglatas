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
    long TerminalCount)
{
    /// <summary>
    /// All buckets are disjoint, non-negative and cover the total. Subtract
    /// from the total rather than adding untrusted counts to avoid overflow.
    /// A valid empty observation is not evidence of maintenance authority.
    /// </summary>
    public bool IsValidPartition()
    {
        var remaining = TotalCount;
        if (remaining < 0)
            return false;

        foreach (var count in new[]
        {
            QueuedEligibleCount, RecoveryEligibleCount, LiveBuildingCount, ReadyCount,
            ExpiryDueCount, AttemptsExhaustedCount, FutureTransitionCount, TerminalCount
        })
        {
            if (count < 0 || count > remaining)
                return false;

            remaining -= count;
        }

        return remaining == 0;
    }
}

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
