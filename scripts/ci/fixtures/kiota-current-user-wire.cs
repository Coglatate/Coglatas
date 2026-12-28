using System.Net;
using System.Net.Http.Json;
using Coglatas.Application.Auth;
using Coglatas.Domain.Enums;
using Coglatas.KiotaPilot;
using Microsoft.Kiota.Abstractions;
using Microsoft.Kiota.Abstractions.Authentication;
using Microsoft.Kiota.Http.HttpClientLibrary;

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
