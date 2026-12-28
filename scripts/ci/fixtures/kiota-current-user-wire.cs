using System.Net;
using System.Net.Http.Json;
using Coglatas.Application.Auth;
using Coglatas.Application.Forms.SurveyManagement;
using Coglatas.Domain.Enums;
using Coglatas.KiotaPilot;
using Microsoft.Kiota.Abstractions;
using Microsoft.Kiota.Abstractions.Authentication;
using Microsoft.Kiota.Http.HttpClientLibrary;
using Server = Coglatas.Web.Models;

var userId = Guid.Parse("1ef33e4b-ec67-4cae-8f6c-c72aac71bc94");
var payload = new CurrentUserResponse(
    userId, "Synthetic User", "user@example.invalid",
    default, UserStatus.Active, ["fixture:read"], null,
    [new(Guid.Parse("5f3e657a-2aee-4ec0-acb2-1c4d9ea403ab"), "Synthetic Workspace", null, default)]);
using var handler = new CurrentUserHandler(payload);
using var http = new HttpClient(handler);
using var adapter = new HttpClientRequestAdapter(new AnonymousAuthenticationProvider(), httpClient: http)
{
    BaseUrl = "https://fixture.example.invalid",
};
var client = new CoglatasClient(adapter);
var result = await client.Api.Auth.Me.GetAsync();
if (result?.UserId != userId || result.DisplayName != payload.DisplayName ||
    result.Email != payload.Email || result.Status != (int)payload.Status ||
    result.SystemRole != (int)payload.SystemRole || result.CurrentWorkspace is not null ||
    result.Capabilities is not [var capability] || capability != "fixture:read" ||
    result.Workspaces is not [var workspace] || workspace.Id != payload.Workspaces[0].Id ||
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

using var surveyHandler = new SurveyTemplatesHandler();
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

if (args is ["--fixtures", var directory])
{
    if (Directory.Exists(directory) || File.Exists(directory))
        throw new IOException("Use a new output directory for contract fixtures.");

    Directory.CreateDirectory(directory);
    using var userContent = JsonContent.Create(payload);
    await WriteFixtureAsync("current-user-200.json", userContent);
    await WriteSurveyFixtureAsync("survey-templates-200-first.json", "");
    await WriteSurveyFixtureAsync("survey-templates-200-last.json", "?cursor=opaque%2B%2F%3D");
    await WriteSurveyFixtureAsync("survey-templates-400.json", "?cursor=invalid");
    await WriteSurveyFixtureAsync("survey-templates-403.json", "?cursor=forbidden");

    async Task WriteFixtureAsync(string name, HttpContent content)
    {
        await using var output = File.Open(Path.Combine(directory, name), FileMode.CreateNew);
        await content.CopyToAsync(output);
    }

    async Task WriteSurveyFixtureAsync(string name, string query)
    {
        using var response = SurveyTemplatesHandler.Response(query);
        await WriteFixtureAsync(name, response.Content);
    }
}
else if (args.Length != 0)
{
    throw new ArgumentException("Specify --fixtures with a new output directory.");
}

sealed class CurrentUserHandler(CurrentUserResponse payload) : HttpMessageHandler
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
            : new HttpResponseMessage(HttpStatusCode.OK) { Content = JsonContent.Create(payload) });
    }
}

sealed class SurveyTemplatesHandler : HttpMessageHandler
{
    protected override Task<HttpResponseMessage> SendAsync(
        HttpRequestMessage request, CancellationToken cancellationToken)
    {
        if (request.Method != HttpMethod.Get ||
            request.RequestUri is not { Host: "fixture.example.invalid", AbsolutePath: "/api/v1/core/survey-templates" } uri)
        {
            throw new InvalidOperationException("Unexpected survey template request.");
        }
        return Task.FromResult(Response(uri.Query));
    }

    public static HttpResponseMessage Response(string query) => query switch
    {
        "" => Page("First template", "opaque+/="),
        "?cursor=opaque%2B%2F%3D" => Page("Final template", null),
        "?cursor=invalid" => Error(HttpStatusCode.BadRequest, "validation_failed"),
        "?cursor=forbidden" => Error(HttpStatusCode.Forbidden, "forbidden"),
        _ => throw new InvalidOperationException("Unexpected survey template cursor."),
    };

    private static HttpResponseMessage Page(string title, string? cursor) => new(HttpStatusCode.OK)
    {
        Content = JsonContent.Create(new Server.ApiSuccessEnvelope<AqManagementPage<AqTemplateSummary>>(
            "fixture", new([new(Guid.Empty, "Workspace", title, 1, Guid.Empty)], cursor), [])),
    };

    private static HttpResponseMessage Error(HttpStatusCode status, string code) => new(status)
    {
        Content = JsonContent.Create(new Server.ApiErrorEnvelope(
            "fixture", new(code, "Synthetic response", null, [], false), "fixture", (int)status)),
    };
}
