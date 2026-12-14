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
    private readonly Counter<long> _registeredEnabled;
    private readonly Counter<long> _registeredDisabled;
    private int _registrationRecorded;

    public AqSyntheticSubmissionRouteMetrics()
    {
        _direct = _meter.CreateCounter<long>("coglatas.aq.synthetic_submission.direct");
        _queue = _meter.CreateCounter<long>("coglatas.aq.synthetic_submission.queue_acquisition");
        _registeredEnabled = _meter.CreateCounter<long>("coglatas.aq.synthetic_submission.registration.enabled");
        _registeredDisabled = _meter.CreateCounter<long>("coglatas.aq.synthetic_submission.registration.disabled");
    }

    internal void RecordRegistration(bool enabled, bool registered)
    {
        if (enabled != registered || Interlocked.Exchange(ref _registrationRecorded, 1) != 0)
            throw new InvalidOperationException("Synthetic admission registration must be observed once and agree with the resolved queue.");

        // Both markers are identity-free unit counters. The host has already
        // checked the effective Test fixture and resolved registration.
        (registered ? _registeredEnabled : _registeredDisabled).Add(1);
    }

    public void RecordDirectAdmission() => _direct.Add(1);
    public void RecordQueueAcquisition() => _queue.Add(1);

    public void Dispose() => _meter.Dispose();
}
