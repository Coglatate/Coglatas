using System.Diagnostics.Metrics;

namespace Coglatas.Application.SurveyFeedback.Csv;

/// <summary>
/// Explicit instrumentation of already returned export work and
/// maintenance receipts. The caller owns this meter and separately establishes
/// authority and telemetry access. No automatic collection, scheduling, alert
/// policy, identity tags, timing or delivery evidence is introduced.
/// </summary>
public sealed class FeedbackExportOperationalMetrics : IDisposable
{
    public const string MeterName = "Coglatas.Aq.DurableExport";

    private readonly Meter _meter = new(MeterName);
    private readonly Counter<long> _attempts;
    private readonly Counter<long> _reconciliations;
    private readonly Counter<long> _cleanups;
    private readonly Histogram<long> _queue;
    private readonly Counter<long> _maintenancePages;
    private readonly Counter<long> _maintenanceScopes;
    private readonly Counter<long> _maintenanceCycles;

    public FeedbackExportOperationalMetrics()
    {
        _attempts = _meter.CreateCounter<long>("coglatas.aq.export.attempt.observed");
        _reconciliations = _meter.CreateCounter<long>("coglatas.aq.export.reconciliation.observed");
        _cleanups = _meter.CreateCounter<long>("coglatas.aq.export.cleanup.observed");
        _queue = _meter.CreateHistogram<long>("coglatas.aq.export.queue.observed");
        _maintenancePages = _meter.CreateCounter<long>("coglatas.aq.export.maintenance.page.observed");
        _maintenanceScopes = _meter.CreateCounter<long>("coglatas.aq.export.maintenance.scope.observed");
        _maintenanceCycles = _meter.CreateCounter<long>("coglatas.aq.export.maintenance.cycle.observed");
    }

    public void RecordAttempt(FeedbackExportAttemptOutcome outcome)
    {
        var label = outcome switch
        {
            FeedbackExportAttemptOutcome.NoEligibleWork => "no_eligible_work",
            FeedbackExportAttemptOutcome.Unavailable => "unavailable",
            FeedbackExportAttemptOutcome.Contended => "contended",
            FeedbackExportAttemptOutcome.AttemptLimitReached => "attempt_limit_reached",
            FeedbackExportAttemptOutcome.Ready => "ready",
            FeedbackExportAttemptOutcome.RetryQueued => "retry_queued",
            FeedbackExportAttemptOutcome.Failed => "failed",
            _ => throw new ArgumentOutOfRangeException(nameof(outcome))
        };
        Add(_attempts, 1, label);
    }

    public void RecordWorkPage(FeedbackExportWorkPageResult result)
    {
        ValidateBound(result.SelectedCount);
        ValidatePartition(result.SelectedCount, result.NoEligibleWorkCount, result.UnavailableCount,
            result.ContendedCount, result.AttemptLimitReachedCount, result.ReadyCount,
            result.RetryQueuedCount, result.FailedCount);

        Add(_attempts, result.NoEligibleWorkCount, "no_eligible_work");
        Add(_attempts, result.UnavailableCount, "unavailable");
        Add(_attempts, result.ContendedCount, "contended");
        Add(_attempts, result.AttemptLimitReachedCount, "attempt_limit_reached");
        Add(_attempts, result.ReadyCount, "ready");
        Add(_attempts, result.RetryQueuedCount, "retry_queued");
        Add(_attempts, result.FailedCount, "failed");
    }

    public void RecordMaintenance(FeedbackExportMaintenancePassResult result)
    {
        ValidateMaintenance(result);
        ObserveMaintenance(result);
    }

    // Only called after the cycle has validated and acknowledged a returned
    // page. Validate every count partition before publishing any observation.
    internal void RecordMaintenancePage(FeedbackExportMaintenanceDispatchResult page)
    {
        ValidateBound(page.Observations.Count);
        foreach (var item in page.Observations)
            if (item.Receipt is { } receipt)
                ValidateMaintenance(receipt);

        var unavailable = 0;
        foreach (var item in page.Observations)
        {
            if (item.Receipt is { } receipt)
                ObserveMaintenance(receipt);
            else
                unavailable++;
        }

        Add(_maintenancePages, 1, "completed");
        Add(_maintenanceScopes, page.Observations.Count - unavailable, "completed");
        Add(_maintenanceScopes, unavailable, "unavailable");
    }

    internal void RecordMaintenanceCycle(FeedbackExportMaintenanceCycleResult result)
    {
        if (result.CompletedPages is < 0 or > 100 || result.ObservedScopes < 0 ||
            result.ObservedScopes > result.CompletedPages * 100 ||
            result.UnavailableScopes < 0 || result.UnavailableScopes > result.ObservedScopes ||
            result is { AuthorityUnavailable: true, SweepCompleted: true })
            throw new ArgumentException("The maintenance cycle observation is invalid.");

        Add(_maintenanceCycles, 1, result.AuthorityUnavailable ? "authority_unavailable" :
            result.SweepCompleted ? "sweep_completed" : "page_budget_exhausted");
    }

    private static void ValidateMaintenance(FeedbackExportMaintenancePassResult result)
    {
        var reconciliation = result.Reconciliation;
        var cleanup = result.Cleanup;
        var health = result.Health;
        ValidateBound(reconciliation.SelectedCount);
        ValidateBound(cleanup.SelectedCount);
        var unchanged = (long)reconciliation.SelectedCount - reconciliation.ExpiredCount - reconciliation.ExhaustedCount;
        ValidatePartition(reconciliation.SelectedCount, reconciliation.ExpiredCount, reconciliation.ExhaustedCount, unchanged);
        ValidatePartition(cleanup.SelectedCount, cleanup.WithoutErrorCount, cleanup.FailedCount);
        ValidatePartition(health.TotalCount, health.QueuedEligibleCount, health.RecoveryEligibleCount,
            health.LiveBuildingCount, health.ReadyCount, health.ExpiryDueCount, health.AttemptsExhaustedCount,
            health.FutureTransitionCount, health.TerminalCount);
    }

    private void ObserveMaintenance(FeedbackExportMaintenancePassResult result)
    {
        var reconciliation = result.Reconciliation;
        var cleanup = result.Cleanup;
        var health = result.Health;
        var unchanged = (long)reconciliation.SelectedCount - reconciliation.ExpiredCount - reconciliation.ExhaustedCount;

        // No measurements are published until the entire receipt is validated.
        // A no-error cleanup includes an idempotent replay or no-op; it is not
        // a byte-deletion counter. A stale candidate may be unchanged.
        Add(_reconciliations, reconciliation.ExpiredCount, "expired");
        Add(_reconciliations, reconciliation.ExhaustedCount, "exhausted");
        Add(_reconciliations, unchanged, "unchanged");
        Add(_cleanups, cleanup.WithoutErrorCount, "without_error");
        Add(_cleanups, cleanup.FailedCount, "failed");

        // These are per-scope observations, not an additive global queue gauge.
        // Include zeroes to preserve empty-bucket observations.
        Observe(health.TotalCount, "total");
        Observe(health.QueuedEligibleCount, "queued_eligible");
        Observe(health.RecoveryEligibleCount, "recovery_eligible");
        Observe(health.LiveBuildingCount, "live_building");
        Observe(health.ReadyCount, "ready");
        Observe(health.ExpiryDueCount, "expiry_due");
        Observe(health.AttemptsExhaustedCount, "attempts_exhausted");
        Observe(health.FutureTransitionCount, "future_transition");
        Observe(health.TerminalCount, "terminal");
    }

    private static void Add(Counter<long> counter, long value, string outcome)
    {
        if (value != 0)
            counter.Add(value, new KeyValuePair<string, object?>("outcome", outcome));
    }

    private void Observe(long value, string state) =>
        _queue.Record(value, new KeyValuePair<string, object?>("state", state));

    private static void ValidateBound(int selected)
    {
        if (selected is < 0 or > 100)
            throw new ArgumentException("The export observation exceeds its bounded selection.");
    }

    private static void ValidatePartition(long total, params long[] counts)
    {
        // Subtraction avoids overflow even on invalid, untrusted observations.
        var remaining = total;
        foreach (var count in counts)
        {
            if (count < 0 || count > remaining)
                throw new ArgumentException("The export observation has an invalid count partition.");
            remaining -= count;
        }
        if (remaining != 0)
            throw new ArgumentException("The export observation has an invalid count partition.");
    }

    public void Dispose() => _meter.Dispose();
}
