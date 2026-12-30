namespace Coglatas.Application.SurveyFeedback.Csv;

/// <summary>
/// An isolated attempt scope bound to a single request by its factory. It must
/// use the existing fenced executor and current source/session authorization.
/// Neither discovery nor scope creation grants requester impersonation.
/// </summary>
public interface IFeedbackExportWorkAttemptScope : IAsyncDisposable
{
    Task<FeedbackExportAttemptOutcome> RunOnceAsync(TimeSpan lease, int maximumAttempts, CancellationToken token);
}

/// <summary>
/// Opens a fresh isolated unit of work per candidate. A future host must supply
/// the real authority and own all scoped dependencies, including disposal.
/// </summary>
public interface IFeedbackExportWorkAttemptScopeFactory
{
    Task<IFeedbackExportWorkAttemptScope> OpenAsync(FeedbackExportExecutionKey key, CancellationToken token);
}

/// <summary>
/// Counts observed attempt outcomes, not durable acceptance or delivery grants.
/// A full page returns a continuation even when no later candidates remain.
/// </summary>
public readonly record struct FeedbackExportWorkPageResult(
    int SelectedCount, int NoEligibleWorkCount, int UnavailableCount, int ContendedCount,
    int AttemptLimitReachedCount, int ReadyCount, int RetryQueuedCount, int FailedCount,
    FeedbackExportPendingWorkPosition? Continuation);

/// <summary>
/// Inactive bounded orchestration for an explicitly authorized requester scope.
/// Each candidate is attempted at most once per page, sequentially in its own
/// disposable scope. No scheduler, enrollment or authority provider is added.
/// </summary>
public sealed class FeedbackExportWorkPage(IFeedbackExportPendingWorkPages discovery,
    IFeedbackExportWorkAttemptScopeFactory scopes)
{
    public async Task<FeedbackExportWorkPageResult> RunPageAsync(Guid tenantId, Guid requesterId,
        TimeSpan lease, int maximumAttempts, FeedbackExportPendingWorkPosition? after, int limit,
        CancellationToken token)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(lease, TimeSpan.FromTicks(10));
        ArgumentOutOfRangeException.ThrowIfLessThan(maximumAttempts, 1);
        ArgumentOutOfRangeException.ThrowIfLessThan(limit, 1);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(limit, 100);
        token.ThrowIfCancellationRequested();
        if (tenantId == Guid.Empty || requesterId == Guid.Empty)
            return default;
        if (after is { } cursor && !InScope(cursor, tenantId, requesterId, maximumAttempts))
            throw new ArgumentException("The work continuation must match the requested scope and retry policy.", nameof(after));

        var selected = await discovery.ListPageAsync(tenantId, requesterId, maximumAttempts, after, limit, token);
        token.ThrowIfCancellationRequested();
        if (selected.Count > limit)
            throw new InvalidOperationException("The work page exceeds its requested bound.");
        var page = selected.Take(limit + 1).ToArray();
        if (page.Length > limit)
            throw new InvalidOperationException("The work page exceeds its requested bound.");

        // Validate every position before opening any attempt scope. A duplicate
        // request identity is invalid even with a different claimed expiry.
        var seen = new HashSet<Guid>();
        var previous = after;
        if (after is { } position)
            seen.Add(position.Key.ExportRequestId);
        foreach (var candidate in page)
        {
            if (!InScope(candidate, tenantId, requesterId, maximumAttempts) ||
                !seen.Add(candidate.Key.ExportRequestId) ||
                (previous is { } prior && Compare(candidate, prior) <= 0))
                throw new InvalidOperationException("The work page contains an invalid candidate or order.");
            previous = candidate;
        }

        var noEligible = 0;
        var unavailable = 0;
        var contended = 0;
        var exhausted = 0;
        var ready = 0;
        var retry = 0;
        var failed = 0;
        foreach (var candidate in page)
        {
            token.ThrowIfCancellationRequested();
            FeedbackExportAttemptOutcome outcome;
            await using (var attempt = await scopes.OpenAsync(candidate.Key, token))
            {
                token.ThrowIfCancellationRequested();
                outcome = await attempt.RunOnceAsync(lease, maximumAttempts, token);
                token.ThrowIfCancellationRequested();
            }
            token.ThrowIfCancellationRequested();
            switch (outcome)
            {
                case FeedbackExportAttemptOutcome.NoEligibleWork: noEligible++; break;
                case FeedbackExportAttemptOutcome.Unavailable: unavailable++; break;
                case FeedbackExportAttemptOutcome.Contended: contended++; break;
                case FeedbackExportAttemptOutcome.AttemptLimitReached: exhausted++; break;
                case FeedbackExportAttemptOutcome.Ready: ready++; break;
                case FeedbackExportAttemptOutcome.RetryQueued: retry++; break;
                case FeedbackExportAttemptOutcome.Failed: failed++; break;
                default: throw new InvalidOperationException("The work attempt returned an unknown outcome.");
            }
        }

        // Unavailable and retry outcomes do not starve later candidates.
        // Unknown exceptions/cancellation propagate without acknowledging a
        // page. A subsequent sweep re-reads durable state; no rollback claim.
        return new(page.Length, noEligible, unavailable, contended, exhausted, ready,
            retry, failed, page.Length == limit ? page[^1] : null);
    }

    private static bool InScope(FeedbackExportPendingWorkPosition candidate,
        Guid tenantId, Guid requesterId, int maximumAttempts) =>
        candidate.Key is { } key && key.TenantId == tenantId && key.RequesterId == requesterId &&
        key.ExportRequestId != Guid.Empty && candidate.MaximumAttempts == maximumAttempts &&
        candidate.ExpiresAtUtc != default && candidate.ExpiresAtUtc.Offset == TimeSpan.Zero &&
        candidate.ExpiresAtUtc.Ticks % 10 == 0;

    private static int Compare(FeedbackExportPendingWorkPosition left, FeedbackExportPendingWorkPosition right)
    {
        var expiry = left.ExpiresAtUtc.CompareTo(right.ExpiresAtUtc);
        return expiry != 0 ? expiry : left.Key.ExportRequestId.CompareTo(right.Key.ExportRequestId);
    }
}
