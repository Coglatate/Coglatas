namespace Coglatas.Application.SurveyFeedback.Csv;

/// <summary>
/// A bounded maintenance page. WithoutErrorCount includes no-op observations
/// for which retirement proof was unavailable; it is not a deleted-byte count.
/// A full page returns a continuation even if the following page is empty.
/// </summary>
public readonly record struct FeedbackExportCleanupSweepResult(
    int SelectedCount, int WithoutErrorCount, int FailedCount, FeedbackExportRetiredClaim? Continuation);

/// <summary>
/// Inactive cleanup orchestration for an explicitly authorized maintenance scope.
/// Discovery is not retirement proof: every candidate still goes through the
/// existing locked inventory and sealed storage boundary. No durable cursor,
/// automatic scheduling, authority grant, or metadata deletion is provided.
/// </summary>
public sealed class FeedbackExportCleanupSweep(IFeedbackExportRetiredClaims discovery,
    FeedbackExportClaimCleanup cleanup)
{
    public async Task<FeedbackExportCleanupSweepResult> ReconcilePageAsync(Guid tenantId, Guid requesterId,
        FeedbackExportRetiredClaim? after, int limit, CancellationToken cancellationToken)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(limit, 1);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(limit, 100);
        cancellationToken.ThrowIfCancellationRequested();
        if (tenantId == Guid.Empty || requesterId == Guid.Empty)
            return default;

        if (after is { } cursor && !InScope(cursor, tenantId, requesterId))
            throw new ArgumentException("The cleanup continuation must belong to the requested scope.", nameof(after));

        var selected = await discovery.ListAsync(tenantId, requesterId, after, limit, cancellationToken);
        cancellationToken.ThrowIfCancellationRequested();
        if (selected.Count > limit)
            throw new InvalidOperationException("The cleanup page exceeds its requested bound.");
        var page = selected.ToArray();

        // Validate the entire page before any storage operation. A malformed
        // adapter response cannot cross scope or advance a cursor backwards.
        var previous = after;
        foreach (var candidate in page)
        {
            if (!InScope(candidate, tenantId, requesterId) ||
                (previous is { } position && Compare(candidate, position) <= 0))
                throw new InvalidOperationException("The cleanup page contains an invalid candidate or order.");
            previous = candidate;
        }

        var withoutError = 0;
        var failed = 0;
        foreach (var candidate in page)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var result = await cleanup.ReconcileAsync(candidate.Key, candidate.ClaimToken, cancellationToken);
            cancellationToken.ThrowIfCancellationRequested();
            if (result.IsSuccess)
                withoutError++;
            else
                failed++;
        }

        // A reported storage failure does not starve later claims. A future
        // sweep starts without a cursor and rediscovers retained reservations.
        // Unknown exceptions/cancellation propagate without a page receipt.
        return new(page.Length, withoutError, failed, page.Length == limit ? page[^1] : null);
    }

    private static bool InScope(FeedbackExportRetiredClaim candidate, Guid tenantId, Guid requesterId) =>
        candidate.Key is { } key && key.TenantId == tenantId && key.RequesterId == requesterId &&
        key.ExportRequestId != Guid.Empty && candidate.ClaimToken != Guid.Empty;

    private static int Compare(FeedbackExportRetiredClaim left, FeedbackExportRetiredClaim right)
    {
        var request = left.Key.ExportRequestId.CompareTo(right.Key.ExportRequestId);
        return request != 0 ? request : left.ClaimToken.CompareTo(right.ClaimToken);
    }
}
