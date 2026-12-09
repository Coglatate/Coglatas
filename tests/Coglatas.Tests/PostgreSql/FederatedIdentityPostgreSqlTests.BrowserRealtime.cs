using System.Collections.Concurrent;
using System.Net;
using System.Security.Claims;
using System.Security.Cryptography;
using Coglatas.Application.Realtime;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Web;
using Coglatas.Web.Realtime;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Coglatas.Tests.PostgreSql;

public sealed partial class FederatedIdentityPostgreSqlTests
{
    [PostgreSqlFact]
    public Task ChromiumFederatedSocketDeniesDeliveryAfterAbsoluteExpiry() =>
        VerifyBrowserRealtimeAsync("chromium", "expiry");

    [PostgreSqlFact]
    public Task ChromiumFederatedSocketDeniesDeliveryAfterConnectionRevision() =>
        VerifyBrowserRealtimeAsync("chromium", "revision");

    [PostgreSqlFact]
    public Task WebKitFederatedSocketDeniesDeliveryAfterAbsoluteExpiry() =>
        VerifyBrowserRealtimeAsync("webkit", "expiry");

    [PostgreSqlFact]
    public Task WebKitFederatedSocketDeniesDeliveryAfterConnectionRevision() =>
        VerifyBrowserRealtimeAsync("webkit", "revision");

    private static async Task VerifyBrowserRealtimeAsync(string engine, string mode)
    {
        var root = Environment.GetEnvironmentVariable("COGLATAS_OIDC_BROWSER_ROOT");
        Assert.False(string.IsNullOrWhiteSpace(root));
        var repository = Path.GetFullPath(root!);
        var webRoot = Path.Combine(repository, "frontend", "dist", "coglatas-web");
        var signalrScript = Path.Combine(repository, "frontend", "node_modules", "@microsoft",
            "signalr", "dist", "browser", "signalr.js");
        Assert.True(AngularSpaFallback.HasAngularBuild(webRoot));
        Assert.True(File.Exists(signalrScript));

        await WithDatabase(async database =>
        {
            var invite = Convert.ToHexString(RandomNumberGenerator.GetBytes(32)).ToLowerInvariant();
            var control = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
            var graph = await SeedAsync(database, now: DateTimeOffset.UtcNow, browserInvite: invite);
            var clock = new LiveRealtimeClock();
            await using var host = await OidcTestHost.CreateAsync(database, graph,
                new BrowserFixture(webRoot, control, mode, signalrScript), clock);
            var trace = host.Services.GetRequiredService<BrowserRealtimeTrace>();
            try
            {
                await ExecuteBrowserJourneyAsync(repository, engine, invite, control, mode,
                    engine == "chromium" ? host.TlsFixtureFingerprint() : null);
            }
            catch (Exception exception)
            {
                throw new InvalidOperationException(
                    $"Browser realtime qualification failed. Server observations: {trace.Snapshot()}.",
                    exception);
            }

            await using var verify = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var user = await verify.Users.SingleAsync(item => item.NormalizedEmail == InviteEmail.ToUpperInvariant());
            Assert.Empty(user.PasswordHash);
            Assert.Equal(1L, await CountLinksAsync(database));
            Assert.NotNull((await verify.Invites.SingleAsync(item => item.Id == graph.Invite.Id)).AcceptedAt);
            var session = await verify.Sessions.SingleAsync(item => item.UserId == user.Id);
            Assert.Equal(graph.ConnectionId, session.FederatedConnectionId);
            Assert.Equal(1, host.Provider.ExchangeCount);
            var registry = host.Services.GetRequiredService<HubSubscriptionRegistry>();
            using var cleanupDeadline = new CancellationTokenSource(TimeSpan.FromSeconds(10));
            while (registry.GetForTarget(graph.Tenant.Id, RealtimeSubscriptionType.User, user.Id).Count != 0)
                await Task.Delay(TimeSpan.FromMilliseconds(50), cleanupDeadline.Token);
            Console.WriteLine($"OIDC_BROWSER_REALTIME_QUALIFIED {engine} {mode}");
        });
    }

    // Fixed-value observations of the isolated host's transport boundary.
    // Never retain query strings, cookies, identities or raw header values.
    private sealed class BrowserRealtimeTrace
    {
        private readonly ConcurrentQueue<string> _observations = new();

        public void Record(string observation) => _observations.Enqueue(observation);
        public string Snapshot() => string.Join(", ", _observations.ToArray());

        public async Task ObserveIngressAsync(HttpContext context, Func<Task> next)
        {
            if (context.Request.Path == "/hubs/app" &&
                (HttpMethods.IsGet(context.Request.Method) || context.Request.Method == "CONNECT"))
            {
                Record(HttpMethods.IsGet(context.Request.Method) ? "ingress-get" : "ingress-connect");
                Record(context.Request.Headers.ContainsKey("Origin") ? "origin-present" : "origin-absent");
                context.Response.OnStarting(() =>
                {
                    Record($"response-{context.Response.StatusCode}");
                    return Task.CompletedTask;
                });
            }
            await next();
        }

        public async Task ObservePrincipalAsync(HttpContext context, Func<Task> next)
        {
            if (context.Request.Path == "/hubs/app" &&
                (HttpMethods.IsGet(context.Request.Method) || context.Request.Method == "CONNECT"))
            {
                Record(context.User.Identity?.IsAuthenticated == true ? "principal-authenticated" : "principal-anonymous");
            }
            await next();
        }
    }

    // These routes exist only in the isolated test host. They are loopback
    // restricted, require the canonical authenticated cookie and use the host's
    // normal CSRF middleware for both POST requests. Mutation parameters and
    // identity targets are fixed by the synthetic fixture, not the browser.
    private static void MapBrowserRealtimeFixture(WebApplication app, string database, Graph graph,
        BrowserFixture browser, LiveRealtimeClock clock)
    {
        if (browser.RealtimeMode is not ("expiry" or "revision") || browser.SignalrScript is null)
            throw new InvalidOperationException("Missing isolated browser realtime configuration.");
        var script = browser.SignalrScript;
        if (!File.Exists(script))
            throw new InvalidOperationException("Missing locked SignalR browser library.");

        app.MapGet("/host-test/realtime-page", (HttpContext context) =>
            IPAddress.IsLoopback(context.Connection.RemoteIpAddress!)
                ? Results.Content("""
                    <!doctype html><html lang="en"><head><title>Realtime qualification</title>
                    <script src="/host-test/signalr.js" defer></script></head><body>Realtime qualification</body></html>
                    """, "text/html; charset=utf-8")
                : Results.NotFound()).RequireAuthorization();
        app.MapGet("/host-test/signalr.js", (HttpContext context) =>
            IPAddress.IsLoopback(context.Connection.RemoteIpAddress!)
                ? Results.File(script, "application/javascript")
                : Results.NotFound()).RequireAuthorization();

        app.MapPost("/host-test/realtime-positive", (HttpContext context, HubSubscriptionRegistry registry) =>
            RunBrowserDispatchAsync(context, registry, database, graph, browser, clock, invalidate: false))
            .RequireAuthorization();
        app.MapPost("/host-test/realtime-revoke", (HttpContext context, HubSubscriptionRegistry registry) =>
            RunBrowserDispatchAsync(context, registry, database, graph, browser, clock, invalidate: true))
            .RequireAuthorization();
    }

    private static async Task<IResult> RunBrowserDispatchAsync(HttpContext context, HubSubscriptionRegistry registry,
        string database, Graph graph, BrowserFixture browser, LiveRealtimeClock clock, bool invalidate)
    {
        if (!IPAddress.IsLoopback(context.Connection.RemoteIpAddress!) ||
            context.Request.Headers["X-Fixture-Control"].ToString() != browser.Control ||
            !Guid.TryParse(context.User.FindFirstValue(ClaimTypes.NameIdentifier), out var userId) ||
            !Guid.TryParse(context.User.FindFirstValue("session_id"), out var sessionId))
            return Results.NotFound();

        var subscriptions = registry.GetForTarget(graph.Tenant.Id, RealtimeSubscriptionType.User, userId);
        var subscription = Assert.Single(subscriptions);
        Assert.Equal(sessionId, subscription.SessionId);
        if (invalidate)
        {
            if (browser.RealtimeMode == "expiry")
                clock.Advance(TimeSpan.FromHours(1));
            else
                await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                    UPDATE federated_identity_connections SET "Enabled"=false WHERE "Id"=@id;
                    UPDATE federated_identity_connections SET "Enabled"=true WHERE "Id"=@id;
                    """, ("id", graph.ConnectionId));
            // Retain the old subscription so a denied dispatch is not merely
            // the consequence of an already empty subscription registry.
            Assert.Contains(registry.GetForTarget(graph.Tenant.Id, RealtimeSubscriptionType.User, userId),
                item => item.ConnectionId == subscription.ConnectionId);
        }

        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(context.RequestAborted);
        deadline.CancelAfter(TimeSpan.FromSeconds(20));
        var eventId = await QueueLiveEventAsync(database, graph, userId);
        var row = await AwaitLiveDispatchAsync(database, eventId, deadline.Token);
        Assert.Equal(invalidate ? "NoAuthorizedRecipient" : null, row.LastErrorCode);
        return Results.Json(new { eventId, outcome = row.LastErrorCode ?? "Delivered" });
    }
}
