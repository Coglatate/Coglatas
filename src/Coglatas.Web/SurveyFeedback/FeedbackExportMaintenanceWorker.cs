using Coglatas.Application.SurveyFeedback.Csv;

namespace Coglatas.Web.SurveyFeedback;

/// <summary>
/// Explicitly constructed single-tenant maintenance worker. The injected
/// cycle must own its continuation and a host-authorized page runner.
/// No automatic production registration, tenant enumeration, user session,
/// or source-data access is introduced by this worker.
/// </summary>
public sealed class FeedbackExportMaintenanceWorker : BackgroundService
{
    private readonly FeedbackExportMaintenanceCycle _cycle;
    private readonly TimeSpan _interval;
    private readonly TimeProvider _timeProvider;

    public FeedbackExportMaintenanceWorker(FeedbackExportMaintenanceCycle cycle,
        TimeSpan interval, TimeProvider timeProvider)
    {
        ArgumentNullException.ThrowIfNull(cycle);
        ArgumentNullException.ThrowIfNull(timeProvider);
        ArgumentOutOfRangeException.ThrowIfLessThan(interval, TimeSpan.FromSeconds(1));
        ArgumentOutOfRangeException.ThrowIfGreaterThan(interval, TimeSpan.FromDays(1));
        _cycle = cycle;
        _interval = interval;
        _timeProvider = timeProvider;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            await _cycle.RunAsync(stoppingToken);

            // Fixed delay after the completed cycle: never queue overlapping
            // ticks or try to catch up a backlog of elapsed timer events.
            // Unexpected errors propagate to the host's failure policy.
            await Task.Delay(_interval, _timeProvider, stoppingToken);
        }
    }
}
