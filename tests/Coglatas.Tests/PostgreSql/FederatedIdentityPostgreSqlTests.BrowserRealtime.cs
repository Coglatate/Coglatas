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

    [PostgreSqlFact]
    public Task ChromiumAngularFederatedFacadeClearsStateAfterAbsoluteExpiry() =>
        VerifyBrowserRealtimeAsync("chromium", "facade-expiry");

    [PostgreSqlFact]
    public Task ChromiumAngularFederatedFacadeClearsStateAfterConnectionRevision() =>
        VerifyBrowserRealtimeAsync("chromium", "facade-revision");

    [PostgreSqlFact]
    public Task WebKitAngularFederatedFacadeClearsStateAfterAbsoluteExpiry() =>
        VerifyBrowserRealtimeAsync("webkit", "facade-expiry");

    [PostgreSqlFact]
    public Task WebKitAngularFederatedFacadeClearsStateAfterConnectionRevision() =>
        VerifyBrowserRealtimeAsync("webkit", "facade-revision");

    [PostgreSqlFact]
    public Task ChromiumAngularAutonomousMonitorClosesAfterAbsoluteExpiry() =>
        VerifyBrowserRealtimeAsync("chromium", "autonomous-expiry");

    [PostgreSqlFact]
    public Task ChromiumAngularAutonomousMonitorClosesAfterConnectionRevision() =>
        VerifyBrowserRealtimeAsync("chromium", "autonomous-revision");

    [PostgreSqlFact]
    public Task WebKitAngularAutonomousMonitorClosesAfterAbsoluteExpiry() =>
        VerifyBrowserRealtimeAsync("webkit", "autonomous-expiry");

    [PostgreSqlFact]
    public Task WebKitAngularAutonomousMonitorClosesAfterConnectionRevision() =>
        VerifyBrowserRealtimeAsync("webkit", "autonomous-revision");

    private static bool IsAutonomousBrowserMode(string? mode) =>
        mode is "autonomous-expiry" or "autonomous-revision";

    private static bool IsFacadeBrowserMode(string? mode) =>
        mode is "facade-expiry" or "facade-revision" || IsAutonomousBrowserMode(mode);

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
            var clock = new LiveRealtimeClock { MonitorEnabled = IsAutonomousBrowserMode(mode) };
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
            var monitor = host.Services.GetRequiredService<FederatedRealtimeSessionMonitor>();
            while (registry.GetForTarget(graph.Tenant.Id, RealtimeSubscriptionType.User, user.Id).Count != 0 ||
                   monitor.TrackedCount != 0)
                await Task.Delay(TimeSpan.FromMilliseconds(50), cleanupDeadline.Token);

            if (IsAutonomousBrowserMode(mode))
            {
                // Only after the independently observed physical closure and
                // browser state clearing: dispatch is not the termination trigger.
                var blocked = await QueueLiveEventAsync(database, graph, user.Id);
                using var dispatchDeadline = new CancellationTokenSource(TimeSpan.FromSeconds(20));
                Assert.Equal("NoAuthorizedRecipient",
                    (await AwaitLiveDispatchAsync(database, blocked, dispatchDeadline.Token)).LastErrorCode);
            }
            Console.WriteLine($"OIDC_BROWSER_REALTIME_QUALIFIED {engine} {mode}");
        });
    }

    // Fixed-value observations of the isolated host's transport boundary.
    // Never retain query strings, cookies, identities or raw header values.
    private sealed class BrowserRealtimeTrace
    {
        private readonly ConcurrentQueue<string> _observations = new();
        // Only active, authenticated WebSocket requests in this isolated host.
        // The fixture uses a session-bound abort callback to model transport
        // failure; it never retains cookies or accepts a browser-selected ID.
        private readonly ConcurrentDictionary<Guid, Action> _activeSockets = new();
        private int _facadeEnabled;

        public bool FacadeEnabled => Volatile.Read(ref _facadeEnabled) == 1;

        public void EnableFacade() => Interlocked.Exchange(ref _facadeEnabled, 1);

        public Action RequireSocketAbort(Guid sessionId) =>
            _activeSockets.TryGetValue(sessionId, out var abort)
                ? abort : throw new InvalidOperationException("Missing active fixture socket.");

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
            if (context.Request.Path != "/hubs/app" ||
                !(HttpMethods.IsGet(context.Request.Method) || context.Request.Method == "CONNECT"))
            {
                await next();
                return;
            }

            Record(context.User.Identity?.IsAuthenticated == true ? "principal-authenticated" : "principal-anonymous");
            if (!context.WebSockets.IsWebSocketRequest ||
                context.User.Identity?.IsAuthenticated != true ||
                !Guid.TryParse(context.User.FindFirstValue("session_id"), out var sessionId))
            {
                await next();
                return;
            }

            Action abort = context.Abort;
            if (!_activeSockets.TryAdd(sessionId, abort))
                throw new InvalidOperationException("Unexpected duplicate fixture transport.");
            try
            {
                await next();
            }
            finally
            {
                _activeSockets.TryRemove(sessionId, out _);
            }
        }
    }

    // These routes exist only in the isolated test host. They are loopback
    // restricted, require the canonical authenticated cookie and use the host's
    // normal CSRF middleware for both POST requests. Mutation parameters and
    // identity targets are fixed by the synthetic fixture, not the browser.
    private static void MapBrowserRealtimeFixture(WebApplication app, string database, Graph graph,
        BrowserFixture browser, LiveRealtimeClock clock)
    {
        if (browser.RealtimeMode is not ("expiry" or "revision" or "facade-expiry" or "facade-revision" or "autonomous-expiry" or "autonomous-revision") || browser.SignalrScript is null)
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

        if (IsFacadeBrowserMode(browser.RealtimeMode))
        {
            app.MapPost("/host-test/realtime-facade-enable", (HttpContext context, BrowserRealtimeTrace trace) =>
            {
                if (!IPAddress.IsLoopback(context.Connection.RemoteIpAddress!) ||
                    context.Request.Headers["X-Fixture-Control"].ToString() != browser.Control)
                    return Results.NotFound();

                trace.EnableFacade();
                return Results.NoContent();
            }).RequireAuthorization();
        }

        // Autonomous journeys use only this persisted-authority transition.
        // They never call the earlier fixture-controlled transport abort route.
        if (IsAutonomousBrowserMode(browser.RealtimeMode))
        {
            app.MapPost("/host-test/realtime-autonomous-invalidate", async (HttpContext context,
                HubSubscriptionRegistry registry, FederatedRealtimeSessionMonitor monitor) =>
            {
                if (!IPAddress.IsLoopback(context.Connection.RemoteIpAddress!) ||
                    context.Request.Headers["X-Fixture-Control"].ToString() != browser.Control ||
                    !Guid.TryParse(context.User.FindFirstValue(ClaimTypes.NameIdentifier), out var userId) ||
                    !Guid.TryParse(context.User.FindFirstValue("session_id"), out var sessionId))
                    return Results.NotFound();

                Assert.Equal(1, monitor.TrackedCount);
                var subscription = Assert.Single(registry.GetForTarget(graph.Tenant.Id, RealtimeSubscriptionType.User, userId));
                Assert.Equal(sessionId, subscription.SessionId);
                if (browser.RealtimeMode == "autonomous-expiry")
                    clock.Advance(TimeSpan.FromHours(1));
                else
                    await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                        UPDATE federated_identity_connections SET "Enabled"=false WHERE "Id"=@id;
                        UPDATE federated_identity_connections SET "Enabled"=true WHERE "Id"=@id;
                        """, ("id", graph.ConnectionId));

                // No outbox work, Context.Abort, group removal, or client
                // invocation is performed by this fixture endpoint.
                return Results.NoContent();
            }).RequireAuthorization();
        }

        app.MapPost("/host-test/realtime-positive", (HttpContext context, HubSubscriptionRegistry registry) =>
            RunBrowserDispatchAsync(context, registry, database, graph, browser, clock, invalidate: false))
            .RequireAuthorization();
        if (!IsAutonomousBrowserMode(browser.RealtimeMode))
        {
            app.MapPost("/host-test/realtime-revoke", (HttpContext context, HubSubscriptionRegistry registry) =>
                RunBrowserDispatchAsync(context, registry, database, graph, browser, clock, invalidate: true))
                .RequireAuthorization();
        }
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
            if (browser.RealtimeMode is "expiry" or "facade-expiry")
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
        if (invalidate && IsFacadeBrowserMode(browser.RealtimeMode))
        {
            // Release the real transport only after the denied dispatch and
            // response complete. The production browser transport, including
            // its own reconnect policy, must detect the lost session itself.
            var abort = context.RequestServices.GetRequiredService<BrowserRealtimeTrace>()
                .RequireSocketAbort(sessionId);
            context.Response.OnCompleted(() =>
            {
                abort();
                return Task.CompletedTask;
            });
        }
        return Results.Json(new { eventId, outcome = row.LastErrorCode ?? "Delivered" });
    }
}
