using System.Net;
using System.Text;
using System.Text.Json;
using Coglatas.ConnectorPilot;
using Coglatas.ConnectorPilot.Models;
using Microsoft.Kiota.Abstractions.Authentication;
using Microsoft.Kiota.Http.HttpClientLibrary;

var directory = args.Single();
var firstBody = File.ReadAllText(Path.Combine(directory, "200-first.json"));
using var wire = JsonDocument.Parse(firstBody);
var sourceItems = wire.RootElement.GetProperty("items");
if (sourceItems[0].GetProperty("label").ValueKind != JsonValueKind.Null ||
    sourceItems[1].TryGetProperty("label", out _))
{
    throw new InvalidOperationException("Fixtures lost absent-versus-null semantics.");
}

using var http = new HttpClient(new CatalogHandler(directory));
using var adapter = new HttpClientRequestAdapter(new AnonymousAuthenticationProvider(), httpClient: http);
var client = new CatalogClient(adapter);
var first = await client.V1.Items.GetAsync();
if (first?.NextCursor != "page-two" ||
    first.Items is not [{ Id: "retained", Label: null }, { Id: "omitted", Label: null }] ||
    first.Items.Any(item => item.AdditionalData.ContainsKey("label")))
{
    throw new InvalidOperationException("Unexpected first page or representation of label presence.");
}

#if KIOTA_BACKING_STORE
if (first.Items.Any(item => item.BackingStore.Enumerate().Any(entry => entry.Key == "label")))
{
    throw new InvalidOperationException("Backing store now retains label presence. Revisit the decision.");
}
#endif

var last = await client.V1.Items.GetAsync(config => config.QueryParameters.Cursor = first.NextCursor);
if (last is not { NextCursor: null, Items: [{ Id: "final", Label: "Final item" }] })
{
    throw new InvalidOperationException("Unexpected last page.");
}

try
{
    await client.V1.Items.GetAsync(config => config.QueryParameters.Cursor = "limited");
    throw new InvalidOperationException("Expected the generated rate-limit response.");
}
catch (CatalogError error) when (error is { ResponseStatusCode: 429, Code: "rate_limited" })
{
}

Console.WriteLine("Catalog wire passed. Generated models collapse missing and explicit null labels.");

sealed class CatalogHandler(string directory) : HttpMessageHandler
{
    protected override Task<HttpResponseMessage> SendAsync(
        HttpRequestMessage request, CancellationToken cancellationToken)
    {
        if (request.Method != HttpMethod.Get ||
            request.RequestUri is not { Host: "catalog.example.invalid", AbsolutePath: "/v1/items" } uri)
        {
            throw new InvalidOperationException("Unexpected catalog request.");
        }
        var (status, fixture) = uri.Query switch
        {
            "" => (HttpStatusCode.OK, "200-first.json"),
            "?cursor=page-two" => (HttpStatusCode.OK, "200-last.json"),
            "?cursor=limited" => (HttpStatusCode.TooManyRequests, "429-limited.json"),
            _ => throw new InvalidOperationException("Unexpected catalog cursor."),
        };
        return Task.FromResult(new HttpResponseMessage(status)
        {
            Content = new StringContent(File.ReadAllText(Path.Combine(directory, fixture)),
                Encoding.UTF8, "application/json"),
        });
    }
}
