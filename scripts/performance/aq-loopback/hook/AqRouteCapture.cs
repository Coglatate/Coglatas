/// <summary>
/// Process-lifetime, identity-free route aggregates. The hook serializes all
/// access under its existing lock. No per-request records are retained.
/// A complete sidecar is written only on the final host flush.
/// </summary>
internal sealed class AqRouteCapture
{
    private const string Direct = "coglatas.aq.synthetic_submission.direct";
    private const string Queue = "coglatas.aq.synthetic_submission.queue_acquisition";
    private readonly Bucket _direct = new();
    private readonly Bucket _queue = new();
    private readonly DateTimeOffset _started;
    private DateTimeOffset _last;
    private bool _clockOrderValid;
    private long _invalidMeasurements;

    public AqRouteCapture(DateTimeOffset started)
    {
        _started = started;
        _last = started;
        _clockOrderValid = started.Offset == TimeSpan.Zero;
    }

    public void Record(string name, double value, int tagCount, DateTimeOffset at)
    {
        ObserveClock(at);
        // Route meters publish exact integer increments. Do not accept a
        // tolerance around one, rounded values, NaN or infinity.
        if (BitConverter.DoubleToInt64Bits(value) != BitConverter.DoubleToInt64Bits(1d) ||
            tagCount != 0 || name is not (Direct or Queue))
        {
            _invalidMeasurements++;
            return;
        }

        (name == Direct ? _direct : _queue).Add(at);
    }

    public object Complete(DateTimeOffset completed)
    {
        ObserveClock(completed);
        return new
        {
            schemaVersion = 1,
            captureStartedUtc = _started,
            captureCompletedUtc = completed,
            clockOrderValid = _clockOrderValid,
            invalidMeasurements = _invalidMeasurements,
            direct = _direct.Snapshot(),
            queueAcquisition = _queue.Snapshot()
        };
    }

    private void ObserveClock(DateTimeOffset at)
    {
        if (at.Offset != TimeSpan.Zero || at < _last)
            _clockOrderValid = false;
        _last = at;
    }

    private sealed class Bucket
    {
        private long _count;
        private DateTimeOffset? _first;
        private DateTimeOffset? _last;

        public void Add(DateTimeOffset at)
        {
            _count++;
            _first ??= at;
            _last = at;
        }

        public object Snapshot() => new { count = _count, firstUtc = _first, lastUtc = _last };
    }
}
