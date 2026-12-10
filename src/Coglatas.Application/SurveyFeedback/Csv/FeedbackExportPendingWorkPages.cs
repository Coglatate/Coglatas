namespace Coglatas.Application.SurveyFeedback.Csv;

/// <summary>
/// One observed pending candidate, also usable as an exclusive continuation.
/// Expiry and identity are immutable request ordering keys. The retry limit
/// binds the continuation to the same selection policy, not to authority.
/// </summary>
public readonly record struct FeedbackExportPendingWorkPosition(
    FeedbackExportExecutionKey Key, DateTimeOffset ExpiresAtUtc, int MaximumAttempts);

/// <summary>
/// Inactive keyset polling within one explicitly authorized tenant/requester
/// and retry policy. Callers can visit later candidates even when earlier
/// requests remain unavailable. Each page observes fresh persisted state.
/// Selection never grants execution authority or claim ownership.
/// </summary>
public interface IFeedbackExportPendingWorkPages
{
    Task<IReadOnlyList<FeedbackExportPendingWorkPosition>> ListPageAsync(Guid tenantId, Guid requesterId,
        int maximumAttempts, FeedbackExportPendingWorkPosition? after, int limit, CancellationToken token);
}
