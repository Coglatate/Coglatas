namespace Coglatas.Application.SurveyFeedback.Csv;

/// <summary>
/// An isolated maintenance unit of work for one tenant/requester. The host
/// must separately establish maintenance authority; this scope cannot grant
/// access to feedback source data or impersonate the requester.
/// </summary>
public interface IFeedbackExportMaintenanceScope : IAsyncDisposable
{
    Task<FeedbackExportMaintenancePassResult> RunAsync(int maximumAttempts,
        int reconciliationLimit, int cleanupLimit, FeedbackExportRetiredClaim? cleanupAfter,
        CancellationToken token);
}

/// <summary>
/// Authorize the exact maintenance scope on each open and supply a fresh
/// isolated unit of work. Return null for a known unavailable scope. Unknown
/// authority or infrastructure failures must propagate, not be reported as
/// successful maintenance. No production implementation is registered here.
/// </summary>
public interface IFeedbackExportMaintenanceScopeFactory
{
    Task<IFeedbackExportMaintenanceScope?> TryOpenAsync(
        FeedbackExportMaintenanceScopePosition position, CancellationToken token);
}

/// <summary>
/// If CleanupAfter is present, resume the same requester before moving on.
/// Otherwise the scope is an exclusive requester continuation. Positions
/// are internal traversal hints, never permission or proof of completed work.
/// </summary>
public readonly record struct FeedbackExportMaintenanceDispatchPosition(
    FeedbackExportMaintenanceScopePosition Scope, FeedbackExportRetiredClaim? CleanupAfter);

/// <summary>
/// A null receipt denotes an unavailable scope, not an empty successful pass.
/// </summary>
public readonly record struct FeedbackExportMaintenanceObservation(
    FeedbackExportMaintenanceScopePosition Scope, FeedbackExportMaintenancePassResult? Receipt);

public sealed record FeedbackExportMaintenanceDispatchResult(
    IReadOnlyList<FeedbackExportMaintenanceObservation> Observations,
    FeedbackExportMaintenanceDispatchPosition? Continuation);

/// <summary>
/// Bounded tenant maintenance dispatcher. Visit authorized requester scopes
/// sequentially, dispose each scope before visiting another, and preserve a
/// partial cleanup cursor rather than repeatedly selecting only the first
/// retired claims. This is not a scheduler or source authority provider.
/// </summary>
public sealed class FeedbackExportMaintenanceDispatch(IFeedbackExportMaintenanceScopes discovery,
    IFeedbackExportMaintenanceScopeFactory scopes)
{
    public async Task<FeedbackExportMaintenanceDispatchResult> RunPageAsync(Guid tenantId,
        int maximumAttempts, int scopeLimit, int reconciliationLimit, int cleanupLimit,
        FeedbackExportMaintenanceDispatchPosition? after, CancellationToken token)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(maximumAttempts, 1);
        ArgumentOutOfRangeException.ThrowIfLessThan(scopeLimit, 1);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(scopeLimit, 100);
        ArgumentOutOfRangeException.ThrowIfLessThan(reconciliationLimit, 1);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(reconciliationLimit, 100);
        ArgumentOutOfRangeException.ThrowIfLessThan(cleanupLimit, 1);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(cleanupLimit, 100);
        token.ThrowIfCancellationRequested();
        if (tenantId == Guid.Empty)
            return new([], null);

        if (after is { } position &&
            (!InScope(position.Scope, tenantId, maximumAttempts) ||
             (position.CleanupAfter is { } cleanup && !InScope(cleanup, position.Scope))))
            throw new ArgumentException("The dispatch continuation must match the requested scope and retry policy.", nameof(after));

        var resume = after is { CleanupAfter: not null };
        var remaining = scopeLimit - (resume ? 1 : 0);
        IReadOnlyList<FeedbackExportMaintenanceScopePosition> discovered = [];
        if (remaining > 0)
            discovered = await discovery.ListPageAsync(tenantId, maximumAttempts, after?.Scope, remaining, token);
        token.ThrowIfCancellationRequested();

        if (discovered.Count > remaining)
            throw new InvalidOperationException("The maintenance scope page exceeds its requested bound.");
        var page = discovered.Take(remaining + 1).ToArray();
        if (page.Length > remaining)
            throw new InvalidOperationException("The maintenance scope page exceeds its requested bound.");

        // Validate every discovered position before opening a scope or
        // performing a checkpoint transition, including later candidates.
        var previous = after?.Scope;
        foreach (var candidate in page)
        {
            if (!InScope(candidate, tenantId, maximumAttempts) ||
                (previous is { } prior && candidate.RequesterId.CompareTo(prior.RequesterId) <= 0))
                throw new InvalidOperationException("The maintenance scope page contains an invalid candidate or order.");
            previous = candidate;
        }

        FeedbackExportMaintenanceScopePosition[] positions = resume ? [after!.Value.Scope, .. page] : page;
        var observations = new List<FeedbackExportMaintenanceObservation>(positions.Length);
        foreach (var candidate in positions)
        {
            token.ThrowIfCancellationRequested();
            var cleanupAfter = resume && candidate == after!.Value.Scope ? after.Value.CleanupAfter : null;
            FeedbackExportMaintenancePassResult? receipt = null;
            await using (var scope = await scopes.TryOpenAsync(candidate, token))
            {
                token.ThrowIfCancellationRequested();
                if (scope is not null)
                    receipt = await scope.RunAsync(maximumAttempts, reconciliationLimit, cleanupLimit, cleanupAfter, token);
            }

            token.ThrowIfCancellationRequested();
            observations.Add(new(candidate, receipt));
            if (receipt is not { } completed)
                continue;

            ValidateReceipt(completed, candidate, reconciliationLimit, cleanupLimit, cleanupAfter);
            if (completed.Cleanup.Continuation is { } nextCleanup)
            {
                // Stop before later scopes so no unresolved continuation is
                // lost. A new invocation must reopen and reauthorize this
                // requester; the cursor does not convey that authority.
                return new(observations.AsReadOnly(), new(candidate, nextCleanup));
            }
        }

        // A full page may have no further work; the next empty read ends
        // the sweep. New/retired work behind a cursor is revisited by a
        // subsequent fresh sweep. No durable cursor or atomic receipt.
        return new(observations.AsReadOnly(),
            positions.Length == scopeLimit ? new(positions[^1], null) : null);
    }

    private static bool InScope(FeedbackExportMaintenanceScopePosition position, Guid tenantId, int maximumAttempts) =>
        position.TenantId == tenantId && position.RequesterId != Guid.Empty &&
        position.MaximumAttempts == maximumAttempts;

    private static bool InScope(FeedbackExportRetiredClaim claim, FeedbackExportMaintenanceScopePosition position) =>
        claim.Key is { } key && key.TenantId == position.TenantId && key.RequesterId == position.RequesterId &&
        key.ExportRequestId != Guid.Empty && claim.ClaimToken != Guid.Empty;

    private static int Compare(FeedbackExportRetiredClaim left, FeedbackExportRetiredClaim right)
    {
        var request = left.Key.ExportRequestId.CompareTo(right.Key.ExportRequestId);
        return request != 0 ? request : left.ClaimToken.CompareTo(right.ClaimToken);
    }

    private static void ValidateReceipt(FeedbackExportMaintenancePassResult receipt,
        FeedbackExportMaintenanceScopePosition position, int reconciliationLimit, int cleanupLimit,
        FeedbackExportRetiredClaim? cleanupAfter)
    {
        if (!receipt.Health.IsValidPartition())
            throw new InvalidOperationException("The maintenance queue health receipt is invalid.");

        var reconciliation = receipt.Reconciliation;
        if (reconciliation.SelectedCount < 0 || reconciliation.SelectedCount > reconciliationLimit ||
            reconciliation.ExpiredCount < 0 || reconciliation.ExhaustedCount < 0 ||
            (long)reconciliation.ExpiredCount + reconciliation.ExhaustedCount > reconciliation.SelectedCount)
            throw new InvalidOperationException("The maintenance reconciliation receipt is invalid.");

        var cleanup = receipt.Cleanup;
        if (cleanup.SelectedCount < 0 || cleanup.SelectedCount > cleanupLimit ||
            cleanup.WithoutErrorCount < 0 || cleanup.FailedCount < 0 ||
            (long)cleanup.WithoutErrorCount + cleanup.FailedCount != cleanup.SelectedCount ||
            (cleanup.SelectedCount == cleanupLimit) != cleanup.Continuation.HasValue ||
            (cleanup.Continuation is { } cursor &&
                (!InScope(cursor, position) || (cleanupAfter is { } prior && Compare(cursor, prior) <= 0))))
            throw new InvalidOperationException("The maintenance cleanup receipt is invalid.");
    }
}
