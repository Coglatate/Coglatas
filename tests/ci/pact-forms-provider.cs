#:sdk Microsoft.NET.Sdk.Web
#:property PublishAot=false
#:package PactNet@5.1.0

using System.Net;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using PactNet;
using PactNet.Exceptions;
using PactNet.Verifier;

if (args.Length != 2 || args[1] is not ("original" or "extended" or "missing-instructions"))
    throw new ArgumentException("Supply the pact JSON file and the provider fixture variant.");

const string workspaceId = "00000000-0000-0000-0000-000000000001";
const string formId = "00000000-0000-0000-0000-000000000002";
const string description = "Workshop feedback instructions";
var data = new Dictionary<string, object>
{
    ["id"] = formId,
    ["title"] = "Workshop feedback",
    ["versionNo"] = 1,
    ["description"] = args[1] == "missing-instructions" ? "" : description
};
if (args[1] == "extended") data.Add("extraMetadata", "synthetic");

var builder = WebApplication.CreateBuilder([]);
builder.WebHost.ConfigureKestrel(options => options.Listen(IPAddress.Loopback, 0));
builder.Logging.ClearProviders();
await using var app = builder.Build();
app.MapGet($"/api/v1/core/workspaces/{workspaceId}/survey-forms/{formId}", () => Results.Json(new { data }));
await app.StartAsync();
try
{
    var addresses = app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!;
    using var verifier = new PactVerifier("FormsApiPilot", new PactVerifierConfig());
    verifier.WithHttpEndpoint(new Uri(addresses.Addresses.Single()))
        .WithFileSource(new FileInfo(Path.GetFullPath(args[0])))
        .Verify();
    return 0;
}
catch (PactVerificationFailedException)
{
    return 2;
}
finally
{
    await app.StopAsync();
}
