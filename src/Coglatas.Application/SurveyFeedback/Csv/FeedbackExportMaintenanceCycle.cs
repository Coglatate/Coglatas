namespace Coglatas.Application.SurveyFeedback.Csv;

/// <summary>
/// Fixed, host-supplied bounds for one tenant's maintenance cycle. This is
/// scheduling policy, not evidence that the tenant is authorized for work.
/// </summary>
public sealed record FeedbackExportMaintenanceCyclePolicy(Guid TenantId, int MaximumAttempts,
    int ScopeLimit, int ReconciliationLimit, int CleanupLimit, int PagesPerCycle);

/// <summary>
/// Open an independently authorized tenant unit of work for each page, use
/// the bounded dispatcher, and dispose the unit of work before returning.
/// Null means the maintenance authority is unavailable. Neither a tenant ID
/// nor a cursor conveys authority. Unknown outcomes must propagate.
/// </summary>
public interface IFeedbackExportMaintenanceTenantPageRunner
{
    Task<FeedbackExportMaintenanceDispatchResult?> TryRunPageAsync(
        FeedbackExportMaintenanceCyclePolicy policy, FeedbackExportMaintenanceDispatchPosition? after,
        CancellationToken token);
}

/// <summary>
/// Observations of completed dispatch pages in this cycle, not a durable
/// receipt or a count of deleted artifacts.
/// </summary>
public readonly record struct FeedbackExportMaintenanceCycleResult(
    int CompletedPages, int ObservedScopes, int UnavailableScopes, bool SweepCompleted, bool AuthorityUnavailable);

/// <summary>
/// Sequential, bounded cycle runner with an in-memory continuation. A new
/// process starts a fresh sweep; every page re-establishes host authority.
/// Unknown errors and cancellation preserve the last acknowledged position.
/// </summary>
public sealed class FeedbackExportMaintenanceCycle
{
    private readonly FeedbackExportMaintenanceCyclePolicy _policy;
    private readonly IFeedbackExportMaintenanceTenantPageRunner _pages;
    private readonly FeedbackExportOperationalMetrics? _metrics;
    private FeedbackExportMaintenanceDispatchPosition? _after;
    private int _running;

    public FeedbackExportMaintenanceCycle(FeedbackExportMaintenanceCyclePolicy policy,
        IFeedbackExportMaintenanceTenantPageRunner pages, FeedbackExportOperationalMetrics? metrics = null)
    {
        ArgumentNullException.ThrowIfNull(policy);
        ArgumentNullException.ThrowIfNull(pages);
        if (policy.TenantId == Guid.Empty)
            throw new ArgumentException("The maintenance cycle requires an explicit tenant.", nameof(policy));
        ArgumentOutOfRangeException.ThrowIfLessThan(policy.MaximumAttempts, 1);
        ValidateLimit(policy.ScopeLimit);
        ValidateLimit(policy.ReconciliationLimit);
        ValidateLimit(policy.CleanupLimit);
        ValidateLimit(policy.PagesPerCycle);
        _policy = policy;
        _pages = pages;
        _metrics = metrics;
    }

    public async Task<FeedbackExportMaintenanceCycleResult> RunAsync(CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        if (Interlocked.Exchange(ref _running, 1) != 0)
            throw new InvalidOperationException("A maintenance cycle is already active.");

        try
        {
            var completed = 0;
            var observed = 0;
            var unavailable = 0;
            while (completed < _policy.PagesPerCycle)
            {
                token.ThrowIfCancellationRequested();
                var page = await _pages.TryRunPageAsync(_policy, _after, token);
                token.ThrowIfCancellationRequested();
                if (page is null)
                    return Finish(new(completed, observed, unavailable, false, true));

                ValidatePage(page, _after);
                // Advance only after the awaited runner has disposed its
                // scope and returned a valid page. No exception is converted
                // into an acknowledgement. A restart replays from the start.
                completed++;
                observed += page.Observations.Count;
                unavailable += page.Observations.Count(item => item.Receipt is null);
                _after = page.Continuation;

                // Observe only acknowledged pages. A telemetry failure
                // cannot undo this cursor or a committed maintenance pass.
                _metrics?.RecordMaintenancePage(page);

                if (_after is null)
                    return Finish(new(completed, observed, unavailable, true, false));
            }

            return Finish(new(completed, observed, unavailable, false, false));
        }
        finally
        {
            Volatile.Write(ref _running, 0);
        }
    }

    private FeedbackExportMaintenanceCycleResult Finish(FeedbackExportMaintenanceCycleResult result)
    {
        _metrics?.RecordMaintenanceCycle(result);
        return result;
    }

    private void ValidatePage(FeedbackExportMaintenanceDispatchResult page,
        FeedbackExportMaintenanceDispatchPosition? prior)
    {
        if (page.Observations.Count > _policy.ScopeLimit)
            throw new InvalidOperationException("The maintenance cycle received an oversized dispatch page.");

        var previous = prior?.Scope;
        var canResume = prior is { CleanupAfter: not null };
        if (canResume && (page.Observations.Count == 0 || page.Observations[0].Scope != prior!.Value.Scope))
            throw new InvalidOperationException("The maintenance cycle did not resume its cleanup scope.");

        for (var index = 0; index < page.Observations.Count; index++)
        {
            var observation = page.Observations[index];
            var scope = observation.Scope;
            if (!MatchesPolicy(scope) ||
                (previous is { } position &&
                    (scope.RequesterId.CompareTo(position.RequesterId) < 0 ||
                     (scope.RequesterId == position.RequesterId && !(index == 0 && canResume)))))
                throw new InvalidOperationException("The maintenance cycle received an invalid scope order.");
            if (observation.Receipt is { } receipt)
                ValidateReceipt(receipt);
            if (observation.Receipt?.Cleanup.Continuation is { } cleanup &&
                (index != page.Observations.Count - 1 || page.Continuation != new FeedbackExportMaintenanceDispatchPosition(scope, cleanup)))
                throw new InvalidOperationException("The maintenance cycle lost a partial cleanup continuation.");
            previous = scope;
        }

        if (page.Continuation is not { } next)
        {
            if (page.Observations.Count == _policy.ScopeLimit)
                throw new InvalidOperationException("The maintenance cycle lost a full-page continuation.");
            return;
        }

        if (page.Observations.Count == 0 || next.Scope != page.Observations[^1].Scope ||
            next == prior ||
            (next.CleanupAfter is { } claim &&
                (claim.Key is not { } key || key.TenantId != next.Scope.TenantId ||
                 key.RequesterId != next.Scope.RequesterId || key.ExportRequestId == Guid.Empty ||
                 claim.ClaimToken == Guid.Empty ||
                 page.Observations[^1].Receipt?.Cleanup.Continuation != claim ||
                 (prior is { CleanupAfter: { } old } && prior.Value.Scope == next.Scope &&
                     CompareClaims(claim, old) <= 0))) ||
            (next.CleanupAfter is null && page.Observations.Count != _policy.ScopeLimit))
            throw new InvalidOperationException("The maintenance cycle received an invalid continuation.");
    }

    private void ValidateReceipt(FeedbackExportMaintenancePassResult receipt)
    {
        if (!receipt.Health.IsValidPartition())
            throw new InvalidOperationException("The maintenance cycle received an invalid health partition.");

        var reconciliation = receipt.Reconciliation;
        if (reconciliation.SelectedCount < 0 || reconciliation.SelectedCount > _policy.ReconciliationLimit ||
            reconciliation.ExpiredCount < 0 || reconciliation.ExhaustedCount < 0 ||
            (long)reconciliation.ExpiredCount + reconciliation.ExhaustedCount > reconciliation.SelectedCount)
            throw new InvalidOperationException("The maintenance cycle received an invalid reconciliation receipt.");

        var cleanup = receipt.Cleanup;
        if (cleanup.SelectedCount < 0 || cleanup.SelectedCount > _policy.CleanupLimit ||
            cleanup.WithoutErrorCount < 0 || cleanup.FailedCount < 0 ||
            (long)cleanup.WithoutErrorCount + cleanup.FailedCount != cleanup.SelectedCount ||
            (cleanup.SelectedCount == _policy.CleanupLimit) != cleanup.Continuation.HasValue)
            throw new InvalidOperationException("The maintenance cycle received an invalid cleanup receipt.");
    }

    private bool MatchesPolicy(FeedbackExportMaintenanceScopePosition scope) =>
        scope.TenantId == _policy.TenantId && scope.RequesterId != Guid.Empty &&
        scope.MaximumAttempts == _policy.MaximumAttempts;

    private static int CompareClaims(FeedbackExportRetiredClaim left, FeedbackExportRetiredClaim right)
    {
        var request = left.Key.ExportRequestId.CompareTo(right.Key.ExportRequestId);
        return request != 0 ? request : left.ClaimToken.CompareTo(right.ClaimToken);
    }

    private static void ValidateLimit(int value)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(value, 1);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(value, 100);
    }
}
