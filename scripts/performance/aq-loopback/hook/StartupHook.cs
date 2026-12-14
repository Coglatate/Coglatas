using System.Diagnostics;
using System.Diagnostics.Metrics;
using System.Text.Json;

internal sealed class StartupHook
{
    private static readonly MeterListener Listener = new();
    private static readonly object Gate = new();
    private static readonly Dictionary<string, MetricBucket> Window = new();
    private static readonly double[] Limits = [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 3, 5, 10, 20, 30];
    private static EfPhaseMetrics? _efPhases;
    private static IDisposable? _efSubscription;
    private static TextWriter? _output;
    private static TextWriter? _routeOutput;
    private static AqRouteCapture? _routeCapture;
    private static long _lastFlush;
    private static int _flushing;
    private static bool _finished;

    public static void Initialize()
    {
        var path = Environment.GetEnvironmentVariable("AQ_DIAGNOSTIC_HOST_METRICS");
        if (string.IsNullOrWhiteSpace(path))
            return;

        var fixture = Environment.GetEnvironmentVariable("AQ_MEASUREMENT_FIXTURE");
        var binding = Environment.GetEnvironmentVariable("ASPNETCORE_URLS");
        if (fixture != "fresh-exclusive-synthetic-loopback"
            || !Uri.TryCreate(binding, UriKind.Absolute, out var endpoint)
            || endpoint.Scheme != "http" || endpoint.Host != "127.0.0.1"
            || endpoint.Port < 1024 || endpoint.PathAndQuery != "/"
            || endpoint.UserInfo.Length != 0 || endpoint.Fragment.Length != 0)
            return;

        _output = new StreamWriter(File.Open(path, FileMode.CreateNew, FileAccess.Write));
        var routePath = Environment.GetEnvironmentVariable("AQ_DIAGNOSTIC_ROUTE_RECEIPT");
        if (!string.IsNullOrWhiteSpace(routePath))
        {
            // This sidecar is only for a dedicated Test process. The product
            // separately gates the actual route meter on the synthetic fixture.
            var aspnet = Environment.GetEnvironmentVariable("ASPNETCORE_ENVIRONMENT");
            var dotnet = Environment.GetEnvironmentVariable("DOTNET_ENVIRONMENT");
            if (aspnet != "Test" || (!string.IsNullOrEmpty(dotnet) && dotnet != "Test")
                || !Path.IsPathFullyQualified(routePath))
                throw new InvalidOperationException("Route evidence requires an explicit Test process and an absolute output path.");
            _routeOutput = new StreamWriter(File.Open(routePath, FileMode.CreateNew, FileAccess.Write));
            _routeCapture = new AqRouteCapture(DateTimeOffset.UtcNow);
        }
        _lastFlush = Stopwatch.GetTimestamp();
        Listener.InstrumentPublished = (instrument, listener) =>
        {
            if (instrument.Meter.Name == "Coglatas.Aq" && instrument.Name == "coglatas.aq.admission.duration"
                || instrument.Meter.Name == "Coglatas.Aq.SyntheticSubmissionRoute" && instrument.Name is
                    "coglatas.aq.synthetic_submission.direct" or "coglatas.aq.synthetic_submission.queue_acquisition" or
                    "coglatas.aq.synthetic_submission.registration.enabled" or "coglatas.aq.synthetic_submission.registration.disabled"
                || instrument.Meter.Name == "Microsoft.AspNetCore.Hosting" && instrument.Name == "http.server.request.duration"
                || instrument.Meter.Name == "Npgsql" && instrument.Name is
                    "db.client.connection.count" or "db.client.connection.max" or
                    "db.client.connection.npgsql.pending_requests" or "db.client.connection.npgsql.timeouts" or
                    "db.client.operation.duration")
            {
                listener.EnableMeasurementEvents(instrument);
            }
        };
        Listener.SetMeasurementEventCallback<double>(Record);
        Listener.SetMeasurementEventCallback<long>((metric, value, tags, state) => Record(metric, value, tags, state));
        Listener.SetMeasurementEventCallback<int>((metric, value, tags, state) => Record(metric, value, tags, state));
        Listener.SetMeasurementEventCallback<float>((metric, value, tags, state) => Record(metric, value, tags, state));
        Listener.Start();
        if (Environment.GetEnvironmentVariable("AQ_DIAGNOSTIC_EF_PHASES") == "1")
        {
            _efPhases = new EfPhaseMetrics((name, value) => RecordValue(name, value, duration: true));
            _efSubscription = DiagnosticListener.AllListeners.Subscribe(_efPhases);
        }
        var timer = new Timer(_ => Flush(false), null, 2_000, 2_000);
        AppDomain.CurrentDomain.ProcessExit += (_, _) =>
        {
            timer.Dispose();
            var spin = new SpinWait();
            while (Volatile.Read(ref _flushing) != 0)
                spin.SpinOnce();
            _efSubscription?.Dispose();
            _efPhases?.Dispose();
            Flush(true);
            Listener.Dispose();
            _output?.Dispose();
            _routeOutput?.Dispose();
        };
    }

    private static void Record(Instrument metric, double value, ReadOnlySpan<KeyValuePair<string, object?>> tags, object? state)
    {
        // The startup marker is captured separately from timed route counts
        // and the existing windowed performance-metric contract.
        if (metric.Meter.Name == "Coglatas.Aq.SyntheticSubmissionRoute" && metric.Name is
            "coglatas.aq.synthetic_submission.registration.enabled" or "coglatas.aq.synthetic_submission.registration.disabled")
        {
            lock (Gate)
            {
                if (!_finished)
                    _routeCapture?.RecordRegistration(metric.Name, value, tags.Length, DateTimeOffset.UtcNow);
            }
            return;
        }

        string suffix = "";
        if (metric.Meter.Name == "Coglatas.Aq")
        {
            var outcome = StringTag(tags, "outcome");
            suffix = outcome is "success" or "rejected" or "error" or "canceled" ? "." + outcome : ".other";
        }
        else if (metric.Meter.Name == "Microsoft.AspNetCore.Hosting")
        {
            var route = StringTag(tags, "http.route");
            suffix = route switch
            {
                "api/v1/public/surveys/{code}/submissions" or "/api/v1/public/surveys/{code}/submissions" => ".submission",
                "api/v1/core/presentations/{id:guid}/feedback-summary" or "/api/v1/core/presentations/{id:guid}/feedback-summary" => ".summary",
                _ => ".other"
            };
        }
        else if (metric.Name == "db.client.connection.count")
        {
            var connection = StringTag(tags, "db.client.connection.state");
            suffix = connection is "idle" or "used" ? "." + connection : ".other";
        }

        RecordValue(metric.Name + suffix, value, metric.Name.EndsWith(".duration", StringComparison.Ordinal),
            metric.Meter.Name == "Coglatas.Aq.SyntheticSubmissionRoute" ? tags.Length : null);
    }

    private static void RecordValue(string name, double value, bool duration, int? routeTagCount = null)
    {
        lock (Gate)
        {
            if (_finished)
                return;
            if (routeTagCount is { } tagCount)
                _routeCapture?.Record(name, value, tagCount, DateTimeOffset.UtcNow);
            if (!double.IsFinite(value) || value < 0)
                return;
            if (!Window.TryGetValue(name, out var bucket))
            {
                bucket = new MetricBucket();
                Window.Add(name, bucket);
            }
            bucket.Count++;
            bucket.Sum += value;
            bucket.Max = Math.Max(bucket.Max, value);
            if (duration)
            {
                var index = Array.BinarySearch(Limits, value);
                bucket.DurationBuckets[index < 0 ? ~index : index]++;
            }
        }
    }

    private static string? StringTag(ReadOnlySpan<KeyValuePair<string, object?>> tags, string key)
    {
        foreach (var tag in tags)
            if (tag.Key == key)
                return tag.Value as string;
        return null;
    }

    private static void Flush(bool finish)
    {
        if (Interlocked.Exchange(ref _flushing, 1) != 0)
            return;
        try
        {
            Listener.RecordObservableInstruments();
            var now = Stopwatch.GetTimestamp();
            lock (Gate)
            {
                if (_finished)
                    return;
                _finished = finish;
                var packet = new
                {
                    at = DateTimeOffset.UtcNow,
                    elapsedMs = Stopwatch.GetElapsedTime(_lastFlush, now).TotalMilliseconds,
                    durationBucketUpperSeconds = Limits,
                    metrics = Window
                };
                _output?.WriteLine(JsonSerializer.Serialize(packet));
                _output?.Flush();
                Window.Clear();
                _lastFlush = now;
                if (finish && _routeCapture is { } capture && _routeOutput is { } routeOutput)
                {
                    routeOutput.WriteLine(JsonSerializer.Serialize(capture.Complete(DateTimeOffset.UtcNow)));
                    routeOutput.Flush();
                }
            }
        }
        finally
        {
            Volatile.Write(ref _flushing, 0);
        }
    }

    private sealed class MetricBucket
    {
        public long Count { get; set; }
        public double Sum { get; set; }
        public double Max { get; set; }
        public int[] DurationBuckets { get; } = new int[Limits.Length + 1];
    }
}
