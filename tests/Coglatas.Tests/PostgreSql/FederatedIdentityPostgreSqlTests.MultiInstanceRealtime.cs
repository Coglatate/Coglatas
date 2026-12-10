using System.Net;
using System.Net.WebSockets;
using Coglatas.Application.Realtime;
using Coglatas.Web.Realtime;
using Microsoft.Extensions.DependencyInjection;

namespace Coglatas.Tests.PostgreSql;

public sealed partial class FederatedIdentityPostgreSqlTests
{
    [PostgreSqlFact]
    public Task IndependentMonitorsCloseBothConnectionsOnSharedRevisionChange() =>
        VerifyIndependentMonitorsAsync(revokeOneFirst: false);

    [PostgreSqlFact]
    public Task IndependentMonitorsKeepUnrevokedSessionActiveUntilSharedRevisionChange() =>
        VerifyIndependentMonitorsAsync(revokeOneFirst: true);

    private static Task VerifyIndependentMonitorsAsync(bool revokeOneFirst) =>
        WithDatabase(async database =>
        {
            var graph = await SeedAsync(database, now: DateTimeOffset.UtcNow);

            // Separate real Kestrel listeners, DI containers, data-protection
            // keys, monitor registries and independently issued sessions.
            // Shared PostgreSQL is the only common authority. Keep outbox
            // routing out of scope: no scale-out backplane is under test.
            await using var hostA = await OidcTestHost.CreateAsync(database, graph,
                new LiveRealtimeClock { MonitorEnabled = true, DispatchEnabled = false });
            using var browserA = hostA.CreateBrowser();
            var identityA = await SignInForMonitorAsync(hostA, browserA, Token);
            await AssertCommittedAsync(database, graph, identityA.UserId);

            await using var hostB = await OidcTestHost.CreateAsync(database, graph,
                new LiveRealtimeClock { MonitorEnabled = true, DispatchEnabled = false });
            using var browserB = hostB.CreateBrowser();
            var identityB = await SignInForMonitorAsync(hostB, browserB, null);
            Assert.Equal(identityA.UserId, identityB.UserId);
            Assert.NotEqual(identityA.SessionId, identityB.SessionId);
            Assert.Equal(1, hostA.Provider.ExchangeCount);
            Assert.Equal(1, hostB.Provider.ExchangeCount);

            var monitorA = hostA.Services.GetRequiredService<FederatedRealtimeSessionMonitor>();
            var monitorB = hostB.Services.GetRequiredService<FederatedRealtimeSessionMonitor>();
            var registryA = hostA.Services.GetRequiredService<HubSubscriptionRegistry>();
            var registryB = hostB.Services.GetRequiredService<HubSubscriptionRegistry>();
            Assert.NotSame(monitorA, monitorB);
            Assert.NotSame(registryA, registryB);

            using var socketA = new ClientWebSocket();
            using var socketB = new ClientWebSocket();
            using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(90));
            var wireA = await ConnectMonitorSocketAsync(socketA, browserA, deadline.Token);
            var wireB = await ConnectMonitorSocketAsync(socketB, browserB, deadline.Token);
            Assert.Equal(1, monitorA.TrackedCount);
            Assert.Equal(1, monitorB.TrackedCount);
            Assert.Equal(identityA.SessionId, Assert.Single(
                registryA.GetForTarget(graph.Tenant.Id, RealtimeSubscriptionType.User, identityA.UserId)).SessionId);
            Assert.Equal(identityB.SessionId, Assert.Single(
                registryB.GetForTarget(graph.Tenant.Id, RealtimeSubscriptionType.User, identityB.UserId)).SessionId);
            await Task.Delay(TimeSpan.FromSeconds(2), deadline.Token);
            Assert.Equal(WebSocketState.Open, socketA.State);
            Assert.Equal(WebSocketState.Open, socketB.State);

            if (revokeOneFirst)
            {
                await using (var scope = CreateScope(database, graph.Tenant, DateTimeOffset.UtcNow))
                {
                    var result = await scope.Sessions.RevokeSessionAsync(identityA.SessionId,
                        null, "Synthetic single-session monitor verification", deadline.Token);
                    Assert.True(result.IsSuccess, result.Error);
                }

                // No application invocation or fixture-driven abort on A.
                await wireA.AssertServerClosedWithoutDeliveryAsync().WaitAsync(
                    TimeSpan.FromSeconds(25), deadline.Token);
                await AwaitMonitorCleanupAsync(monitorA, registryA, graph, identityA, deadline.Token);
                using (var deniedA = await browserA.GetAsync("/api/auth/host-test", deadline.Token))
                    Assert.Equal(HttpStatusCode.Unauthorized, deniedA.StatusCode);

                // The sibling session is not revoked merely because the same
                // account or provider connection had another revoked session.
                Assert.Equal(1, monitorB.TrackedCount);
                Assert.Equal(WebSocketState.Open, socketB.State);
                using (var allowedB = await browserB.GetAsync("/api/auth/host-test", deadline.Token))
                    Assert.Equal(HttpStatusCode.OK, allowedB.StatusCode);
                await wireB.SendAsync("""{"type":1,"invocationId":"still-valid","target":"SubscribeUser","arguments":[]}""");
                await wireB.AssertSubscribedAsync("still-valid");
            }

            // A persisted connection revision change must be observed by both
            // independent monitors without process-local notification or dispatch.
            await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                UPDATE federated_identity_connections SET "Enabled"=false WHERE "Id"=@id;
                UPDATE federated_identity_connections SET "Enabled"=true WHERE "Id"=@id;
                """, ("id", graph.ConnectionId));
            var closureB = wireB.AssertServerClosedWithoutDeliveryAsync();
            if (revokeOneFirst)
                await closureB.WaitAsync(TimeSpan.FromSeconds(25), deadline.Token);
            else
                await Task.WhenAll(wireA.AssertServerClosedWithoutDeliveryAsync(), closureB)
                    .WaitAsync(TimeSpan.FromSeconds(25), deadline.Token);

            await AwaitMonitorCleanupAsync(monitorA, registryA, graph, identityA, deadline.Token);
            await AwaitMonitorCleanupAsync(monitorB, registryB, graph, identityB, deadline.Token);
            using var rejectedA = await browserA.GetAsync("/api/auth/host-test", deadline.Token);
            using var rejectedB = await browserB.GetAsync("/api/auth/host-test", deadline.Token);
            Assert.Equal(HttpStatusCode.Unauthorized, rejectedA.StatusCode);
            Assert.Equal(HttpStatusCode.Unauthorized, rejectedB.StatusCode);
        });

    private static async Task<HostIdentity> SignInForMonitorAsync(
        OidcTestHost host, HttpClient browser, string? invite)
    {
        var challenge = await StartChallengeAsync(browser, host.Provider, invite);
        using var callback = await browser.GetAsync(challenge.Callback);
        Assert.Equal(HttpStatusCode.Redirect, callback.StatusCode);
        Assert.Equal(HostSuccessPath, callback.Headers.Location?.OriginalString);
        host.AssertBoundedCookie(callback);
        using var response = await browser.GetAsync("/api/auth/host-test");
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var identity = await response.Content.ReadFromJsonAsync<HostIdentity>();
        Assert.NotNull(identity);
        Assert.NotEqual(Guid.Empty, identity.UserId);
        Assert.NotEqual(Guid.Empty, identity.SessionId);
        return identity;
    }

    private static async Task<LiveSignalRWire> ConnectMonitorSocketAsync(
        ClientWebSocket socket, HttpClient browser, CancellationToken cancellationToken)
    {
        socket.Options.SetRequestHeader("Origin", HostOrigin);
        await socket.ConnectAsync(new Uri("wss://portal.example.test/hubs/app"), browser, cancellationToken);
        var wire = new LiveSignalRWire(socket, cancellationToken);
        await wire.SendAsync("""{"protocol":"json","version":1}""");
        using (var handshake = await wire.ReadAsync())
        {
            Assert.NotNull(handshake);
            Assert.Empty(handshake.RootElement.EnumerateObject());
        }
        await wire.SendAsync("""{"type":1,"invocationId":"active","target":"SubscribeUser","arguments":[]}""");
        await wire.AssertSubscribedAsync("active");
        return wire;
    }

    private static async Task AwaitMonitorCleanupAsync(
        FederatedRealtimeSessionMonitor monitor, HubSubscriptionRegistry registry,
        Graph graph, HostIdentity identity, CancellationToken cancellationToken)
    {
        using var cleanup = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        cleanup.CancelAfter(TimeSpan.FromSeconds(10));
        while (monitor.TrackedCount != 0 ||
               registry.GetForTarget(graph.Tenant.Id, RealtimeSubscriptionType.User, identity.UserId).Count != 0)
            await Task.Delay(50, cleanup.Token);
    }
}
