using System.Diagnostics.Metrics;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Web.SurveyFeedback;

namespace Coglatas.Tests.Aq;

public sealed class FeedbackExportOperationalMetricsTests
{
    [Fact]
    public void ObservationsUseOnlyFixedLabelsAndNeverExposeContinuationIdentity()
    {
        var observed = new List<Measurement>();
        using var listener = Listen(observed);
        using var metrics = new FeedbackExportOperationalMetrics();
        var key = new FeedbackExportExecutionKey(Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid());
        var workCursor = new FeedbackExportPendingWorkPosition(key, DateTimeOffset.UnixEpoch.AddDays(1), 2);
        var cleanupCursor = new FeedbackExportRetiredClaim(key, Guid.NewGuid());

        metrics.RecordWorkPage(new FeedbackExportWorkPageResult(7, 1, 1, 1, 1, 1, 1, 1, workCursor));
        metrics.RecordMaintenance(new FeedbackExportMaintenancePassResult(
            new FeedbackExportReconciliationResult(4, 1, 2),
            new FeedbackExportCleanupSweepResult(3, 2, 1, cleanupCursor),
            new FeedbackExportQueueHealth(10, 1, 2, 1, 1, 1, 1, 1, 2)));

        AssertMeasurements(observed, "coglatas.aq.export.attempt.observed", "outcome",
            ("no_eligible_work", 1), ("unavailable", 1), ("contended", 1), ("attempt_limit_reached", 1),
            ("ready", 1), ("retry_queued", 1), ("failed", 1));
        AssertMeasurements(observed, "coglatas.aq.export.reconciliation.observed", "outcome",
            ("expired", 1), ("exhausted", 2), ("unchanged", 1));
        AssertMeasurements(observed, "coglatas.aq.export.cleanup.observed", "outcome",
            ("without_error", 2), ("failed", 1));
        AssertMeasurements(observed, "coglatas.aq.export.queue.observed", "state",
            ("total", 10), ("queued_eligible", 1), ("recovery_eligible", 2), ("live_building", 1),
            ("ready", 1), ("expiry_due", 1), ("attempts_exhausted", 1), ("future_transition", 1), ("terminal", 2));
        Assert.Equal(21, observed.Count);
    }

    [Fact]
    public void ExplicitRequestObservationUsesTheSameFixedOutcomeCounterForSingleAndPageReceipts()
    {
        var observed = new List<Measurement>();
        using var listener = Listen(observed);
        using var metrics = new FeedbackExportOperationalMetrics();
        var request = new FeedbackExportRequestObservations(metrics);

        foreach (var outcome in Enum.GetValues<FeedbackExportAttemptOutcome>())
            request.RecordAttempt(outcome);
        request.RecordWorkPage(new FeedbackExportWorkPageResult(2, 0, 0, 0, 0, 2, 0, 0, null));
        request.RecordWorkPage(default);
        Assert.Throws<ArgumentOutOfRangeException>(() => request.RecordAttempt((FeedbackExportAttemptOutcome)int.MaxValue));

        AssertMeasurements(observed, "coglatas.aq.export.attempt.observed", "outcome",
            ("no_eligible_work", 1), ("unavailable", 1), ("contended", 1), ("attempt_limit_reached", 1),
            ("ready", 1), ("retry_queued", 1), ("failed", 1), ("ready", 2));
        Assert.Equal(8, observed.Count);
    }

    [Fact]
    public void InvalidReceiptsEmitNothingAndEmptyHealthIncludesEveryZeroBucket()
    {
        var observed = new List<Measurement>();
        using var listener = Listen(observed);
        using var metrics = new FeedbackExportOperationalMetrics();
        AssertInvalidReceipts(metrics);
        Assert.Empty(observed);

        metrics.RecordWorkPage(default);
        Assert.Empty(observed);
        metrics.RecordMaintenance(default);
        Assert.Equal(9, observed.Count);
        AssertMeasurements(observed, "coglatas.aq.export.queue.observed", "state",
            ("total", 0), ("queued_eligible", 0), ("recovery_eligible", 0), ("live_building", 0),
            ("ready", 0), ("expiry_due", 0), ("attempts_exhausted", 0), ("future_transition", 0), ("terminal", 0));
    }

    [Fact]
    public async Task MaintenanceCycleObservesOnlyAcknowledgedPagesAndFixedOutcomes()
    {
        var observed = new List<Measurement>();
        using var listener = Listen(observed);
        using var metrics = new FeedbackExportOperationalMetrics();
        var tenant = Guid.NewGuid();
        var first = new FeedbackExportMaintenanceScopePosition(
            tenant, new Guid("10000000-0000-0000-0000-000000000001"), 3);
        var second = new FeedbackExportMaintenanceScopePosition(
            tenant, new Guid("20000000-0000-0000-0000-000000000001"), 3);
        var firstEnd = new FeedbackExportMaintenanceDispatchPosition(first, null);
        var secondEnd = new FeedbackExportMaintenanceDispatchPosition(second, null);
        var receipt = new FeedbackExportMaintenancePassResult(new(2, 1, 1), default,
            new(2, 0, 0, 0, 0, 0, 0, 0, 2));
        var invalid = new FeedbackExportMaintenancePassResult(default, default,
            new(1, 0, 0, 0, 0, 0, 0, 0, 0));
        var pages = new MetricPages();
        pages.Results.Enqueue(new FeedbackExportMaintenanceDispatchResult([new(first, receipt)], firstEnd));
        pages.Results.Enqueue(new FeedbackExportMaintenanceDispatchResult([new(second, invalid)], secondEnd));
        pages.Results.Enqueue(null);
        pages.Results.Enqueue(new FeedbackExportMaintenanceDispatchResult([new(second, null)], secondEnd));
        pages.Results.Enqueue(new FeedbackExportMaintenanceDispatchResult([], null));
        var cycle = new FeedbackExportMaintenanceCycle(new(tenant, 3, 1, 2, 1, 1), pages, metrics);

        Assert.Equal(new FeedbackExportMaintenanceCycleResult(1, 1, 0, false, false),
            await cycle.RunAsync(CancellationToken.None));
        var acknowledgedCount = observed.Count;
        Assert.True(acknowledgedCount > 0);
        await Assert.ThrowsAsync<InvalidOperationException>(() => cycle.RunAsync(CancellationToken.None));
        Assert.Equal(acknowledgedCount, observed.Count);
        Assert.Equal(new FeedbackExportMaintenanceCycleResult(0, 0, 0, false, true),
            await cycle.RunAsync(CancellationToken.None));
        Assert.Equal(new FeedbackExportMaintenanceCycleResult(1, 1, 1, false, false),
            await cycle.RunAsync(CancellationToken.None));
        Assert.Equal(new FeedbackExportMaintenanceCycleResult(1, 0, 0, true, false),
            await cycle.RunAsync(CancellationToken.None));
        FeedbackExportMaintenanceDispatchPosition?[] expectedMaintenanceDispatchCursors = [null, firstEnd, firstEnd, firstEnd, secondEnd];
        Assert.Equal(expectedMaintenanceDispatchCursors,
            pages.Cursors.ToArray());

        AssertMeasurements(observed, "coglatas.aq.export.reconciliation.observed", "outcome",
            ("expired", 1), ("exhausted", 1));
        AssertMeasurements(observed, "coglatas.aq.export.queue.observed", "state",
            ("total", 2), ("queued_eligible", 0), ("recovery_eligible", 0), ("live_building", 0),
            ("ready", 0), ("expiry_due", 0), ("attempts_exhausted", 0), ("future_transition", 0), ("terminal", 2));
        AssertMeasurements(observed, "coglatas.aq.export.maintenance.page.observed", "outcome",
            ("completed", 1), ("completed", 1), ("completed", 1));
        AssertMeasurements(observed, "coglatas.aq.export.maintenance.scope.observed", "outcome",
            ("completed", 1), ("unavailable", 1));
        AssertMeasurements(observed, "coglatas.aq.export.maintenance.cycle.observed", "outcome",
            ("page_budget_exhausted", 1), ("authority_unavailable", 1),
            ("page_budget_exhausted", 1), ("sweep_completed", 1));
        Assert.Equal(20, observed.Count);
    }

    private sealed class MetricPages : IFeedbackExportMaintenanceTenantPageRunner
    {
        public Queue<FeedbackExportMaintenanceDispatchResult?> Results { get; } = new();
        public List<FeedbackExportMaintenanceDispatchPosition?> Cursors { get; } = [];

        public Task<FeedbackExportMaintenanceDispatchResult?> TryRunPageAsync(
            FeedbackExportMaintenanceCyclePolicy policy, FeedbackExportMaintenanceDispatchPosition? after,
            CancellationToken token)
        {
            token.ThrowIfCancellationRequested();
            Cursors.Add(after);
            return Task.FromResult(Results.Dequeue());
        }
    }

    private static void AssertInvalidReceipts(FeedbackExportOperationalMetrics metrics)
    {
        Assert.Throws<ArgumentException>(() => metrics.RecordWorkPage(
            new FeedbackExportWorkPageResult(1, 0, 0, 0, 0, 2, 0, 0, null)));
        Assert.Throws<ArgumentException>(() => metrics.RecordWorkPage(
            new FeedbackExportWorkPageResult(101, 101, 0, 0, 0, 0, 0, 0, null)));
        Assert.Throws<ArgumentException>(() => metrics.RecordMaintenance(new FeedbackExportMaintenancePassResult(
            new FeedbackExportReconciliationResult(1, 1, 1), default, default)));
        Assert.Throws<ArgumentException>(() => metrics.RecordMaintenance(new FeedbackExportMaintenancePassResult(
            new FeedbackExportReconciliationResult(1, 1, 0),
            new FeedbackExportCleanupSweepResult(1, -1, 2, null), default)));
        Assert.Throws<ArgumentException>(() => metrics.RecordMaintenance(new FeedbackExportMaintenancePassResult(
            new FeedbackExportReconciliationResult(1, 1, 0),
            new FeedbackExportCleanupSweepResult(1, 1, 0, null),
            new FeedbackExportQueueHealth(long.MaxValue, long.MaxValue, 1, 0, 0, 0, 0, 0, 0))));
    }

    private static MeterListener Listen(List<Measurement> observed)
    {
        var listener = new MeterListener
        {
            InstrumentPublished = static (instrument, target) =>
            {
                if (instrument.Meter.Name == FeedbackExportOperationalMetrics.MeterName)
                    target.EnableMeasurementEvents(instrument);
            }
        };
        listener.SetMeasurementEventCallback<long>((instrument, value, tags, _) =>
            observed.Add(new Measurement(instrument.Name, value, tags.ToArray())));
        listener.Start();
        return listener;
    }

    private static void AssertMeasurements(List<Measurement> observed, string instrument, string tag,
        params (string Label, long Value)[] expected)
    {
        var matching = observed.Where(item => item.Instrument == instrument).ToArray();
        Assert.Equal(expected.Length, matching.Length);
        var actual = matching.Select(item =>
        {
            var identity = Assert.Single(item.Tags);
            Assert.Equal(tag, identity.Key);
            return (Label: Assert.IsType<string>(identity.Value), item.Value);
        }).ToArray();
        Assert.Equal(expected, actual);
    }

    private sealed record Measurement(string Instrument, long Value, KeyValuePair<string, object?>[] Tags);
}
