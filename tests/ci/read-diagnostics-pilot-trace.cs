#:property PublishAot=false
#:package Microsoft.Diagnostics.Tracing.TraceEvent@3.1.23

using Microsoft.Diagnostics.Tracing;

using var trace = new EventPipeEventSource(args[0]);
var readyCount = 0;
trace.Dynamic.All += ev =>
{
    if (ev.ProviderName == "CoglatasSyntheticEvents" && ev.EventName == "Ready")
        readyCount++;
};
trace.Process();
Console.WriteLine($"Synthetic Ready events: {readyCount}");
return readyCount > 0 ? 0 : 1;
