using System.Net;
using System.Net.Http.Headers;
using Coglatas.KiotaPilot;
using Microsoft.Kiota.Abstractions;
using Microsoft.Kiota.Abstractions.Authentication;
using Microsoft.Kiota.Http.HttpClientLibrary;

if (args is not [var directory])
    throw new ArgumentException("Specify the directory containing generated server fixtures.");

using var handler = new CurrentUserHandler(directory);
using var http = new HttpClient(handler);
using var adapter = new HttpClientRequestAdapter(new AnonymousAuthenticationProvider(), httpClient: http)
{
    BaseUrl = "https://fixture.example.invalid",
};
var client = new CoglatasClient(adapter);
var result = await client.Api.Auth.Me.GetAsync();
if (result?.UserId != Guid.Parse("1ef33e4b-ec67-4cae-8f6c-c72aac71bc94") ||
    result.DisplayName != "Synthetic User" || result.Email != "user@example.invalid" ||
    result.Status != 0 || result.SystemRole != 0 || result.CurrentWorkspace is not null ||
    result.Capabilities is not [var capability] || capability != "fixture:read" ||
    result.Workspaces is not [var workspace] || workspace.Id != Guid.Parse("5f3e657a-2aee-4ec0-acb2-1c4d9ea403ab") ||
    workspace.Description is not null)
{
    throw new InvalidOperationException("Generated model differs from the server DTO wire values.");
}

handler.Unauthorized = true;
try
{
    await client.Api.Auth.Me.GetAsync();
    throw new InvalidOperationException("Expected a 401 transport failure.");
}
catch (ApiException error) when (error.ResponseStatusCode == 401)
{
}

using var cancellation = new CancellationTokenSource();
handler.Cancel = cancellation.Cancel;
try
{
    await client.Api.Auth.Me.GetAsync(cancellationToken: cancellation.Token);
    throw new InvalidOperationException("Expected request cancellation.");
}
catch (OperationCanceledException) when (cancellation.IsCancellationRequested)
{
}

Console.WriteLine("Kiota current-user wire checks passed.");

using var surveyHandler = new SurveyTemplatesHandler(directory);
using var surveyHttp = new HttpClient(surveyHandler);
using var surveyAdapter = new HttpClientRequestAdapter(new AnonymousAuthenticationProvider(), httpClient: surveyHttp)
{
    BaseUrl = "https://fixture.example.invalid",
};
var templates = new CoglatasClient(surveyAdapter).Api.V1.Core.SurveyTemplates;
var first = await templates.GetAsync();
if (first?.Data is not { Items: [{ Title: "First template" }], NextCursor: "opaque+/=" })
    throw new InvalidOperationException("Unexpected first survey template page.");

var last = await templates.GetAsync(config => config.QueryParameters.Cursor = first.Data.NextCursor);
if (last?.Data is not { Items: [{ Title: "Final template" }], NextCursor: null })
    throw new InvalidOperationException("Unexpected final survey template page.");

foreach (var (cursor, status, code) in new[]
{
    ("invalid", 400, "validation_failed"),
    ("forbidden", 403, "forbidden"),
})
{
    try
    {
        await templates.GetAsync(config => config.QueryParameters.Cursor = cursor);
        throw new InvalidOperationException($"Expected survey template HTTP {status}.");
    }
    catch (Coglatas.KiotaPilot.Models.ApiErrorEnvelope error)
        when (error.ResponseStatusCode == status && error.Error?.Code == code && error.Error.Target is null)
    {
    }
}
Console.WriteLine("Kiota survey-template pagination and error checks passed.");

sealed class CurrentUserHandler(string directory) : HttpMessageHandler
{
    public bool Unauthorized { get; set; }
    public Action? Cancel { get; set; }

    protected override Task<HttpResponseMessage> SendAsync(
        HttpRequestMessage request, CancellationToken cancellationToken)
    {
        if (request.Method != HttpMethod.Get ||
            request.RequestUri?.AbsoluteUri != "https://fixture.example.invalid/api/auth/me" ||
            !request.Headers.Accept.Any(value => value.MediaType == "application/json"))
        {
            throw new InvalidOperationException("Unexpected generated HTTP request.");
        }

        Cancel?.Invoke();
        cancellationToken.ThrowIfCancellationRequested();
        return Task.FromResult(Unauthorized
            ? new HttpResponseMessage(HttpStatusCode.Unauthorized)
            : WireFixtures.Response(directory, "current-user-200.json", HttpStatusCode.OK));
    }
}

sealed class SurveyTemplatesHandler(string directory) : HttpMessageHandler
{
    protected override Task<HttpResponseMessage> SendAsync(
        HttpRequestMessage request, CancellationToken cancellationToken)
    {
        if (request.Method != HttpMethod.Get ||
            request.RequestUri is not { Host: "fixture.example.invalid", AbsolutePath: "/api/v1/core/survey-templates" } uri)
        {
            throw new InvalidOperationException("Unexpected survey template request.");
        }
        var (name, status) = uri.Query switch
        {
            "" => ("survey-templates-200-first.json", HttpStatusCode.OK),
            "?cursor=opaque%2B%2F%3D" => ("survey-templates-200-last.json", HttpStatusCode.OK),
            "?cursor=invalid" => ("survey-templates-400.json", HttpStatusCode.BadRequest),
            "?cursor=forbidden" => ("survey-templates-403.json", HttpStatusCode.Forbidden),
            _ => throw new InvalidOperationException("Unexpected survey template cursor."),
        };
        return Task.FromResult(WireFixtures.Response(directory, name, status));
    }
}

static class WireFixtures
{
    public static HttpResponseMessage Response(string directory, string name, HttpStatusCode status)
    {
        var content = new StreamContent(File.OpenRead(Path.Combine(directory, name)));
        content.Headers.ContentType = new MediaTypeHeaderValue("application/json");
        return new HttpResponseMessage(status) { Content = content };
    }
}
