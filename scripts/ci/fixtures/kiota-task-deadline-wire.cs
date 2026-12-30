using System.Text.Json;
using Coglatas.Application.Projects;
using Microsoft.Kiota.Abstractions.Serialization;
using Microsoft.Kiota.Abstractions.Store;
using Microsoft.Kiota.Serialization.Json;
using PlainRequest = Coglatas.NullablePilot.Models.TaskUpdateDetailsRequest;
using TrackedRequest = Coglatas.NullableBackingPilot.Models.TaskUpdateDetailsRequest;

var plainWriter = new JsonSerializationWriterFactory();
var trackedWriter = new BackingStoreSerializationWriterProxyFactory(new JsonSerializationWriterFactory());
var web = new JsonSerializerOptions(JsonSerializerDefaults.Web);

var omitted = Parse(plainWriter, new PlainRequest { ExpectedVersion = 7 });
var cleared = Parse(plainWriter, new PlainRequest { ExpectedVersion = 7, DeadlineAt = null });
if (omitted.IsSpecified || cleared.IsSpecified)
    throw new InvalidOperationException("The default writer now preserves explicit null. Revisit the control.");

var trackedOmitted = Parse(trackedWriter, new TrackedRequest { ExpectedVersion = 7 });
var trackedCleared = Parse(trackedWriter, new TrackedRequest { ExpectedVersion = 7, DeadlineAt = null });
var deadline = new DateTimeOffset(2030, 1, 10, 12, 0, 0, TimeSpan.Zero);
var trackedSet = Parse(trackedWriter, new TrackedRequest { ExpectedVersion = 7, DeadlineAt = deadline });
if (trackedOmitted.IsSpecified || !trackedCleared.IsSpecified || trackedCleared.Value is not null ||
    !trackedSet.IsSpecified || trackedSet.Value != deadline)
{
    throw new InvalidOperationException("The backing-store writer did not preserve all deadline states.");
}

Console.WriteLine("The server distinguishes omitted, cleared and set deadlines with the Kiota backing-store writer.");

OptionalDateTimeOffset Parse<T>(ISerializationWriterFactory factory, T request) where T : IParsable
{
    using var writer = factory.GetSerializationWriter("application/json");
    writer.WriteObjectValue(null, request);
    using var content = writer.GetSerializedContent();
    var payload = JsonSerializer.Deserialize<TaskUpdateDetailsRequest>(content, web)
        ?? throw new InvalidOperationException("Failed to deserialize PATCH payload.");
    if (payload.ExpectedVersion != 7)
        throw new InvalidOperationException("Unexpected version in serialized PATCH payload.");
    return payload.DeadlineAt;
}
