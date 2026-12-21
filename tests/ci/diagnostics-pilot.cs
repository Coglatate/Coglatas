#:property PublishAot=false
#:package OpenTelemetry.Exporter.InMemory@1.22.0

using System.Diagnostics;
using System.Diagnostics.Metrics;
using System.Diagnostics.Tracing;
using OpenTelemetry;
using OpenTelemetry.Trace;

const string sourceName = "CoglatasSyntheticDiagnostics";
const string otherSourceName = "CoglatasSyntheticDiagnosticsExcluded";
using var source = new ActivitySource(sourceName);
using var otherSource = new ActivitySource(otherSourceName);
using var events = new PilotEvents();
using var meter = new Meter("CoglatasSyntheticMeter");
var gauge = meter.CreateObservableGauge("pilot.ready", () => 1);
var observed = new List<Activity>();
var exported = new List<Activity>();
using var listener = new ActivityListener
{
    ShouldListenTo = candidate => candidate.Name is sourceName or otherSourceName,
    Sample = (ref ActivityCreationOptions<ActivityContext> _) => ActivitySamplingResult.AllDataAndRecorded,
    ActivityStopped = observed.Add,
};
ActivitySource.AddActivityListener(listener);
var providerBuilder = Sdk.CreateTracerProviderBuilder().AddSource(sourceName);
if (args.Contains("--include-other-source", StringComparer.Ordinal))
    providerBuilder.AddSource(otherSourceName);
using var provider = providerBuilder.AddInMemoryExporter(exported).Build();

using (var operation = source.StartActivity("synthetic.ready") ?? throw new InvalidOperationException("Missing activity"))
{
    operation.SetTag("fixture.version", 1);
    if (!args.Contains("--missing-status", StringComparer.Ordinal))
        operation.SetStatus(ActivityStatusCode.Ok);
    if (observed.Count != 0 || exported.Count != 0)
        throw new InvalidOperationException("Unfinished activity was recorded as complete");
}

if (!provider.ForceFlush() || observed.Count != 1 || exported.Count != 1 ||
    observed.Concat(exported).Any(activity => activity.OperationName != "synthetic.ready" ||
        activity.Status != ActivityStatusCode.Ok || activity.Duration == TimeSpan.Zero ||
        activity.TagObjects.Count() != 1 || !Equals(activity.GetTagItem("fixture.version"), 1)))
{
    Console.Error.WriteLine("Synthetic completion invariant failed.");
    return 1;
}

using (var excluded = otherSource.StartActivity("synthetic.excluded") ?? throw new InvalidOperationException("Missing control activity"))
{
    excluded.SetStatus(ActivityStatusCode.Ok);
}

if (!provider.ForceFlush() || observed.Count != 2 || observed[1].Source.Name != otherSourceName || exported.Count != 1)
{
    Console.Error.WriteLine("Synthetic export source filter invariant failed.");
    return 1;
}

Console.WriteLine("Synthetic activity completed with the expected status and fixture tag.");
if (args.Contains("--diagnostic-target", StringComparer.Ordinal))
{
    for (var interval = 0; interval < 8; interval++)
    {
        events.Ready();
        await Task.Delay(TimeSpan.FromSeconds(1));
    }
}

GC.KeepAlive(gauge);
return 0;

[EventSource(Name = "CoglatasSyntheticEvents")]
sealed class PilotEvents : EventSource
{
    [Event(1)]
    public void Ready() => WriteEvent(1);
}
