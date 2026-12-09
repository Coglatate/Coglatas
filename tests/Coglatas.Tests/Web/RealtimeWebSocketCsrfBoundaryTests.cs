using System.Net.WebSockets;
using System.Security.Claims;
using Coglatas.Web.Configuration;
using Coglatas.Web.Middleware;
using Coglatas.Web.Realtime;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;

namespace Coglatas.Tests.Web;

public sealed class RealtimeWebSocketCsrfBoundaryTests
{
    [Theory]
    [InlineData("verified", true)]
    [InlineData("generic-connect", false)]
    [InlineData("missing-websocket-feature", false)]
    [InlineData("not-websocket-request", false)]
    [InlineData("other-protocol", false)]
    [InlineData("not-extended-connect", false)]
    [InlineData("other-http-version", false)]
    [InlineData("other-path", false)]
    [InlineData("other-endpoint", false)]
    [InlineData("missing-endpoint", false)]
    [InlineData("anonymous", false)]
    [InlineData("missing-origin", false)]
    [InlineData("foreign-origin", false)]
    [InlineData("negotiate-post", false)]
    [InlineData("ordinary-mutation", false)]
    public async Task OnlyVerifiedAuthenticatedAppHubConnectUsesTheWebSocketBoundary(
        string scenario, bool allowed)
    {
        var security = new SecurityOptions { EnableCsrfProtection = true };
        var services = new ServiceCollection();
        services.AddLogging();
        services.AddAntiforgery(options => HttpSecurityPolicy.ConfigureAntiforgery(options, security));
        await using var provider = services.BuildServiceProvider();
        await using var scope = provider.CreateAsyncScope();
        await using var response = new MemoryStream();
        var context = new DefaultHttpContext
        {
            RequestServices = scope.ServiceProvider,
            User = new ClaimsPrincipal(new ClaimsIdentity(
                [new Claim(ClaimTypes.NameIdentifier, "fixture-user")], "fixture"))
        };
        context.Response.Body = response;
        context.Request.Method = "CONNECT";
        context.Request.Protocol = "HTTP/2";
        context.Request.Scheme = "https";
        context.Request.Host = new HostString("portal.example.test");
        context.Request.Path = "/hubs/app";
        context.Request.Headers.Origin = "https://portal.example.test";
        context.SetEndpoint(new Endpoint(_ => Task.CompletedTask,
            new EndpointMetadataCollection(new HubMetadata(typeof(AppHub))), "AppHub fixture"));
        context.Features.Set<IHttpExtendedConnectFeature>(new ExtendedConnectFixture(true, "websocket"));
        context.Features.Set<IHttpWebSocketFeature>(new WebSocketFixture(true));

        switch (scenario)
        {
            case "generic-connect": context.Features.Set<IHttpExtendedConnectFeature>(null); break;
            case "missing-websocket-feature": context.Features.Set<IHttpWebSocketFeature>(null); break;
            case "not-websocket-request": context.Features.Set<IHttpWebSocketFeature>(new WebSocketFixture(false)); break;
            case "other-protocol": context.Features.Set<IHttpExtendedConnectFeature>(new ExtendedConnectFixture(true, "webtransport")); break;
            case "not-extended-connect": context.Features.Set<IHttpExtendedConnectFeature>(new ExtendedConnectFixture(false, "websocket")); break;
            case "other-http-version": context.Request.Protocol = "HTTP/1.1"; break;
            case "other-path": context.Request.Path = "/api/mutate"; break;
            case "other-endpoint": context.SetEndpoint(new Endpoint(_ => Task.CompletedTask,
                new EndpointMetadataCollection(new HubMetadata(typeof(OtherHub))), "Other fixture")); break;
            case "missing-endpoint": context.SetEndpoint(null); break;
            case "anonymous": context.User = new ClaimsPrincipal(new ClaimsIdentity()); break;
            case "missing-origin": context.Request.Headers.Remove("Origin"); break;
            case "foreign-origin": context.Request.Headers.Origin = "https://foreign.example.test"; break;
            case "negotiate-post": context.Request.Method = HttpMethods.Post; context.Request.Path = "/hubs/app/negotiate"; break;
            case "ordinary-mutation": context.Request.Method = HttpMethods.Post; context.Request.Path = "/api/mutate"; break;
        }

        var calls = 0;
        var middleware = new CsrfProtectionMiddleware(_ =>
        {
            calls++;
            return Task.CompletedTask;
        }, scope.ServiceProvider.GetRequiredService<IAntiforgery>(), Options.Create(security),
            NullLogger<CsrfProtectionMiddleware>.Instance);
        await middleware.InvokeAsync(context);

        Assert.Equal(allowed ? 1 : 0, calls);
        Assert.Equal(allowed ? StatusCodes.Status200OK : StatusCodes.Status403Forbidden,
            context.Response.StatusCode);
    }

    private sealed class OtherHub : Hub { }

    private sealed class ExtendedConnectFixture(bool extended, string protocol) : IHttpExtendedConnectFeature
    {
        public bool IsExtendedConnect => extended;
        public string Protocol => protocol;
        public ValueTask<Stream> AcceptAsync() => throw new InvalidOperationException("Fixture must not accept a connection.");
    }

    private sealed class WebSocketFixture(bool isWebSocketRequest) : IHttpWebSocketFeature
    {
        public bool IsWebSocketRequest => isWebSocketRequest;
        public Task<WebSocket> AcceptAsync(WebSocketAcceptContext context) =>
            throw new InvalidOperationException("Fixture must not accept a connection.");
    }
}
