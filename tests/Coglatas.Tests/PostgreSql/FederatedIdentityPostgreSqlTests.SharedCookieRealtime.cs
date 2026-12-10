using System.Net;
using System.Net.WebSockets;
using Coglatas.Application.Realtime;
using Coglatas.Web.Realtime;
using Microsoft.Extensions.DependencyInjection;

namespace Coglatas.Tests.PostgreSql;

public sealed partial class FederatedIdentityPostgreSqlTests
{
    [PostgreSqlFact]
    public Task SharedKeyRingPreservesCanonicalSessionAcrossHostRestartAndRevocation() =>
        WithDatabase(async database =>
        {
            var graph = await SeedAsync(database, now: DateTimeOffset.UtcNow);
            // Synthetic-only key material, created in a private temporary
            // directory and removed after every host has been disposed.
            // This does not configure production key storage or key protection.
            var keyRing = Directory.CreateTempSubdirectory("coglatas-oidc-fixture-");
            try
            {
                using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(90));
                var clock = new LiveRealtimeClock { MonitorEnabled = true, DispatchEnabled = false };
                var issuerCookies = new CookieContainer();
                HostIdentity identity;
                Cookie issuedCookie;
                await using (var issuer = await OidcTestHost.CreateAsync(database, graph, clock, keyRing))
                {
                    using var browser = issuer.CreateBrowser(issuerCookies);
                    identity = await SignInForMonitorAsync(issuer, browser, Token);
                    await AssertCommittedAsync(database, graph, identity.UserId);
                    Assert.Equal(1, issuer.Provider.ExchangeCount);
                    issuedCookie = Assert.Single(issuerCookies.GetCookies(new Uri(HostOrigin)).Cast<Cookie>(),
                        cookie => cookie.Name == ".Coglatas.Auth");
                    Assert.True(issuedCookie.Secure);
                    Assert.True(issuedCookie.HttpOnly);
                    Assert.NotEmpty(keyRing.EnumerateFiles("key-*.xml"));
                }

                // The issuing host is stopped. A separate host with an
                // unrelated key ring must reject the exact authentic cookie.
                await using (var unrelated = await OidcTestHost.CreateAsync(database, graph,
                    new LiveRealtimeClock { MonitorEnabled = true, DispatchEnabled = false }))
                {
                    using var browser = unrelated.CreateBrowser(CopyCanonicalCookie(issuedCookie));
                    using var rejected = await browser.GetAsync("/api/auth/host-test", deadline.Token);
                    Assert.Equal(HttpStatusCode.Unauthorized, rejected.StatusCode);
                    Assert.Equal(0, unrelated.Provider.ExchangeCount);
                }

                // Start two fresh hosts using the persisted fixture key ring.
                // Their independent DI containers and transport registries
                // must resolve the same canonical database session without
                // an additional provider exchange or session issuance.
                await using var hostA = await OidcTestHost.CreateAsync(database, graph,
                    new LiveRealtimeClock { MonitorEnabled = true, DispatchEnabled = false }, keyRing);
                await using var hostB = await OidcTestHost.CreateAsync(database, graph,
                    new LiveRealtimeClock { MonitorEnabled = true, DispatchEnabled = false }, keyRing);
                using var browserA = hostA.CreateBrowser(CopyCanonicalCookie(issuedCookie));
                using var browserB = hostB.CreateBrowser(CopyCanonicalCookie(issuedCookie));
                await AssertSharedCookieIdentityAsync(browserA, identity, deadline.Token);
                await AssertSharedCookieIdentityAsync(browserB, identity, deadline.Token);
                Assert.Equal(0, hostA.Provider.ExchangeCount);
                Assert.Equal(0, hostB.Provider.ExchangeCount);

                var monitorA = hostA.Services.GetRequiredService<FederatedRealtimeSessionMonitor>();
                var monitorB = hostB.Services.GetRequiredService<FederatedRealtimeSessionMonitor>();
                var registryA = hostA.Services.GetRequiredService<HubSubscriptionRegistry>();
                var registryB = hostB.Services.GetRequiredService<HubSubscriptionRegistry>();
                Assert.NotSame(monitorA, monitorB);
                Assert.NotSame(registryA, registryB);

                using var socketA = new ClientWebSocket();
                using var socketB = new ClientWebSocket();
                var wireA = await ConnectMonitorSocketAsync(socketA, browserA, deadline.Token);
                var wireB = await ConnectMonitorSocketAsync(socketB, browserB, deadline.Token);
                Assert.Equal(1, monitorA.TrackedCount);
                Assert.Equal(1, monitorB.TrackedCount);
                Assert.Equal(identity.SessionId, Assert.Single(registryA.GetForTarget(
                    graph.Tenant.Id, RealtimeSubscriptionType.User, identity.UserId)).SessionId);
                Assert.Equal(identity.SessionId, Assert.Single(registryB.GetForTarget(
                    graph.Tenant.Id, RealtimeSubscriptionType.User, identity.UserId)).SessionId);
                var sessionsBefore = await CaptureAuthorityObservationStateAsync(database);
                Assert.Equal(identity.SessionId, Assert.Single(sessionsBefore.Sessions).Id);

                // Persisted local revocation must terminate both transports.
                // No fixture abort, outbox dispatcher or new Hub invocation
                // participates in the observed termination.
                await using (var scope = CreateScope(database, graph.Tenant, DateTimeOffset.UtcNow))
                {
                    var revoked = await scope.Sessions.RevokeSessionAsync(identity.SessionId, null,
                        "Synthetic shared cookie restart verification", deadline.Token);
                    Assert.True(revoked.IsSuccess, revoked.Error);
                }

                await Task.WhenAll(wireA.AssertServerClosedWithoutDeliveryAsync(),
                    wireB.AssertServerClosedWithoutDeliveryAsync())
                    .WaitAsync(TimeSpan.FromSeconds(25), deadline.Token);
                await AwaitMonitorCleanupAsync(monitorA, registryA, graph, identity, deadline.Token);
                await AwaitMonitorCleanupAsync(monitorB, registryB, graph, identity, deadline.Token);
                using var rejectedA = await browserA.GetAsync("/api/auth/host-test", deadline.Token);
                using var rejectedB = await browserB.GetAsync("/api/auth/host-test", deadline.Token);
                Assert.Equal(HttpStatusCode.Unauthorized, rejectedA.StatusCode);
                Assert.Equal(HttpStatusCode.Unauthorized, rejectedB.StatusCode);

                // A subsequent process-local host construction cannot
                // resurrect the revoked database session merely by possessing
                // the same persistent key material.
                await using var replacement = await OidcTestHost.CreateAsync(database, graph,
                    new LiveRealtimeClock { MonitorEnabled = true, DispatchEnabled = false }, keyRing);
                using var staleBrowser = replacement.CreateBrowser(CopyCanonicalCookie(issuedCookie));
                using var stale = await staleBrowser.GetAsync("/api/auth/host-test", deadline.Token);
                Assert.Equal(HttpStatusCode.Unauthorized, stale.StatusCode);
                Assert.Equal(0, replacement.Provider.ExchangeCount);
                Assert.Equal(0, replacement.Services.GetRequiredService<FederatedRealtimeSessionMonitor>().TrackedCount);
                var after = await CaptureAuthorityObservationStateAsync(database);
                var persisted = Assert.Single(after.Sessions);
                Assert.Equal(identity.SessionId, persisted.Id);
                Assert.NotNull(persisted.RevokedAt);
                Assert.Equal(Assert.Single(sessionsBefore.Sessions).ExpiresAt, persisted.ExpiresAt);
            }
            finally
            {
                keyRing.Delete(recursive: true);
            }
        });

    private static CookieContainer CopyCanonicalCookie(Cookie issued)
    {
        var jar = new CookieContainer();
        jar.Add(new Uri(HostOrigin), new Cookie(issued.Name, issued.Value, issued.Path)
        {
            Secure = issued.Secure,
            HttpOnly = issued.HttpOnly,
            Expires = issued.Expires
        });
        return jar;
    }

    private static async Task AssertSharedCookieIdentityAsync(
        HttpClient browser, HostIdentity expected, CancellationToken cancellationToken)
    {
        using var response = await browser.GetAsync("/api/auth/host-test", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(expected, await response.Content.ReadFromJsonAsync<HostIdentity>(cancellationToken));
    }
}
