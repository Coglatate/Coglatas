namespace Coglatas.Application.SurveyFeedback.Csv;

/// <summary>A scoped cleanup candidate, also usable as an exclusive continuation position.</summary>
public readonly record struct FeedbackExportRetiredClaim(FeedbackExportExecutionKey Key, Guid ClaimToken);

/// <summary>
/// Inactive, bounded discovery within an explicitly supplied tenant and requester.
/// A result is only a candidate, not retirement proof or permission to remove bytes.
/// Callers must establish maintenance authority and revalidate each claim through
/// IFeedbackExportCleanupInventory before storage access. Reservations are retained,
/// so a later sweep may rediscover the same claim and must tolerate idempotent replay.
/// </summary>
public interface IFeedbackExportRetiredClaims
{
    Task<IReadOnlyList<FeedbackExportRetiredClaim>> ListAsync(Guid tenantId, Guid requesterId,
        FeedbackExportRetiredClaim? after, int limit, CancellationToken cancellationToken);
}
