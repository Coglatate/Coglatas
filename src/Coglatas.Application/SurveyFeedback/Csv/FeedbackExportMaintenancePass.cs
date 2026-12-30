namespace Coglatas.Application.SurveyFeedback.Csv;

/// <summary>
/// Observations from three sequential maintenance boundaries, not one
/// transactional snapshot. Cleanup counts do not attest to byte deletion.
/// </summary>
public readonly record struct FeedbackExportMaintenancePassResult(
    FeedbackExportReconciliationResult Reconciliation,
    FeedbackExportCleanupSweepResult Cleanup,
    FeedbackExportQueueHealth Health);

/// <summary>
/// Inactive bounded maintenance composition for an explicitly authorized
/// tenant/requester. Reconcile terminal checkpoints before discovering retired
/// claims, then sample queue health. Use a dedicated maintenance unit of work
/// without an enclosing transaction. This is not an authority provider,
/// scheduler, work executor, or production registration.
/// </summary>
public sealed class FeedbackExportMaintenancePass(
    IFeedbackExportWorkReconciliation reconciliation,
    FeedbackExportCleanupSweep cleanup,
    IFeedbackExportQueueHealth health)
{
    public async Task<FeedbackExportMaintenancePassResult> RunAsync(Guid tenantId, Guid requesterId,
        int maximumAttempts, int reconciliationLimit, int cleanupLimit,
        FeedbackExportRetiredClaim? cleanupAfter, CancellationToken token)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(maximumAttempts, 1);
        ArgumentOutOfRangeException.ThrowIfLessThan(reconciliationLimit, 1);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(reconciliationLimit, 100);
        ArgumentOutOfRangeException.ThrowIfLessThan(cleanupLimit, 1);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(cleanupLimit, 100);
        token.ThrowIfCancellationRequested();
        if (tenantId == Guid.Empty || requesterId == Guid.Empty)
            return default;

        // Validate even the later cleanup arguments before any checkpoint
        // transition. Continuation positions carry no storage authority.
        if (cleanupAfter is { } cursor &&
            (cursor.Key is not { } key || key.TenantId != tenantId || key.RequesterId != requesterId ||
                key.ExportRequestId == Guid.Empty || cursor.ClaimToken == Guid.Empty))
            throw new ArgumentException("The cleanup continuation must belong to the requested scope.", nameof(cleanupAfter));

        var reconciled = await reconciliation.ReconcileAsync(tenantId, requesterId,
            maximumAttempts, reconciliationLimit, token);
        token.ThrowIfCancellationRequested();

        // A stale candidate may produce no confirmed transition, but counts
        // cannot be negative, exceed the bound, or overlap.
        if (reconciled.SelectedCount < 0 || reconciled.SelectedCount > reconciliationLimit ||
            reconciled.ExpiredCount < 0 || reconciled.ExhaustedCount < 0 ||
            (long)reconciled.ExpiredCount + reconciled.ExhaustedCount > reconciled.SelectedCount)
            throw new InvalidOperationException("The reconciliation receipt is invalid.");

        var cleaned = await cleanup.ReconcilePageAsync(tenantId, requesterId,
            cleanupAfter, cleanupLimit, token);
        token.ThrowIfCancellationRequested();
        var observed = await health.ReadAsync(tenantId, requesterId, maximumAttempts, token);
        token.ThrowIfCancellationRequested();

        if (!observed.IsValidPartition())
            throw new InvalidOperationException("The maintenance queue health receipt is invalid.");

        // Known cleanup failures remain visible in the receipt; the health
        // read is independent of whether physical artifacts were reclaimed.
        // Unknown exceptions/cancellation yield no receipt. Already committed
        // state and sealed bytes are recovered through the existing boundaries.
        return new(reconciled, cleaned, observed);
    }
}
