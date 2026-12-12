using System.Diagnostics.Metrics;
using Coglatas.Infrastructure.Persistence;

namespace Coglatas.Web.Testing;

/// <summary>
/// Explicit Test-only route invocation counters. No dimensions, identities,
/// response data, or delivery/acceptance credit. The host owns disposal.
/// </summary>
public sealed class AqSyntheticSubmissionRouteMetrics : IAqSyntheticSubmissionRouteObserver, IDisposable
{
    private readonly Meter _meter = new("Coglatas.Aq.SyntheticSubmissionRoute");
    private readonly Counter<long> _direct;
    private readonly Counter<long> _queue;

    public AqSyntheticSubmissionRouteMetrics()
    {
        _direct = _meter.CreateCounter<long>("coglatas.aq.synthetic_submission.direct");
        _queue = _meter.CreateCounter<long>("coglatas.aq.synthetic_submission.queue_acquisition");
    }

    public void RecordDirectAdmission() => _direct.Add(1);
    public void RecordQueueAcquisition() => _queue.Add(1);

    public void Dispose() => _meter.Dispose();
}
