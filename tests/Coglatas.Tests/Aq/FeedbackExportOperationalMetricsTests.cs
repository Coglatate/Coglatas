using System.Diagnostics.Metrics;
using Coglatas.Application.SurveyFeedback.Csv;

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
