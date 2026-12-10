using System.Net;
using System.Net.WebSockets;
using Coglatas.Application.Auth;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Realtime;
using Coglatas.Web.Configuration;
using Coglatas.Web.Controllers;
using Coglatas.Web.Realtime;
using Coglatas.Web.Security;
using Microsoft.AspNetCore.Authentication;
using Microsoft.Extensions.DependencyInjection;

namespace Coglatas.Tests.PostgreSql;

public sealed partial class FederatedIdentityPostgreSqlTests
{
    [PostgreSqlFact]
    public Task DisablingGoogleInitiationPreservesAuthorityAndRejectsRevokedSessionAfterRestart() =>
        WithDatabase(async database =>
        {
            var graph = await SeedAsync(database, now: DateTimeOffset.UtcNow);
            var keyRing = Directory.CreateTempSubdirectory("coglatas-oidc-rollback-fixture-");
            try
            {
                using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(90));
                HostIdentity issued;
                Cookie issuedCookie;
                HostChallenge pendingChallenge;
                var pendingCookies = new CookieContainer();
                await using (var enabled = await OidcTestHost.CreateAsync(database, graph,
                    new LiveRealtimeClock { MonitorEnabled = true, DispatchEnabled = false }, keyRing))
                {
                    var issuedCookies = new CookieContainer();
                    using var browser = enabled.CreateBrowser(issuedCookies);
                    Assert.True((await browser.GetFromJsonAsync<HostAvailability>(
                        "/host-test/google-availability", deadline.Token))!.Available);
                    issued = await SignInForMonitorAsync(enabled, browser, Token);
                    await AssertCommittedAsync(database, graph, issued.UserId);
                    issuedCookie = Assert.Single(issuedCookies.GetCookies(new Uri(HostOrigin)).Cast<Cookie>(),
                        cookie => cookie.Name == ".Coglatas.Auth");

                    // An anonymous returning-sign-in challenge is still
                    // pending when the issuing host is stopped.
                    using var pendingBrowser = enabled.CreateBrowser(pendingCookies);
                    pendingChallenge = await StartChallengeAsync(pendingBrowser, enabled.Provider, null);
                    Assert.Equal(1, enabled.Provider.ExchangeCount);
                }

                // Disable initiation, with no provider client configuration.
                // The production registration path must still provide the
                // persisted federation authority for already issued sessions.
                await using (var disabled = await OidcTestHost.CreateAsync(database, graph,
                    new LiveRealtimeClock { MonitorEnabled = true, DispatchEnabled = false },
                    keyRing, googleEnabled: false))
                {
                    var schemes = disabled.Services.GetRequiredService<IAuthenticationSchemeProvider>();
                    Assert.Null(await schemes.GetSchemeAsync("Coglatas.GoogleOidc"));
                    await using (var scope = disabled.Services.CreateAsyncScope())
                        Assert.NotNull(scope.ServiceProvider.GetRequiredService<IFederatedIdentityRepository>());

                    using var anonymous = disabled.CreateBrowser();
                    Assert.False((await anonymous.GetFromJsonAsync<HostAvailability>(
                        "/host-test/google-availability", deadline.Token))!.Available);
                    var csrf = await anonymous.GetFromJsonAsync<CsrfTokenResponse>(
                        "/api/security/csrf-token", deadline.Token);
                    Assert.NotNull(csrf);
                    using (var start = new HttpRequestMessage(HttpMethod.Post, GoogleOidcHost.StartPath))
                    {
                        start.Content = new FormUrlEncodedContent(Array.Empty<KeyValuePair<string, string>>());
                        start.Headers.Add(SecurityOptions.CsrfHeaderName, csrf.Token);
                        using var unavailable = await anonymous.SendAsync(start, deadline.Token);
                        Assert.Equal(HttpStatusCode.NotFound, unavailable.StatusCode);
                    }

                    using (var pendingBrowser = disabled.CreateBrowser(pendingCookies))
                    using (var callback = await pendingBrowser.GetAsync(pendingChallenge.Callback, deadline.Token))
                        Assert.Equal(HttpStatusCode.NotFound, callback.StatusCode);

                    using var existing = disabled.CreateBrowser(CopyCanonicalCookie(issuedCookie));
                    await AssertSharedCookieIdentityAsync(existing, issued, deadline.Token);
                    Assert.Equal(0, disabled.Provider.ExchangeCount);

                    var monitor = disabled.Services.GetRequiredService<FederatedRealtimeSessionMonitor>();
                    var registry = disabled.Services.GetRequiredService<HubSubscriptionRegistry>();
                    using var socket = new ClientWebSocket();
                    var wire = await ConnectMonitorSocketAsync(socket, existing, deadline.Token);
                    Assert.Equal(1, monitor.TrackedCount);
                    Assert.Equal(issued.SessionId, Assert.Single(registry.GetForTarget(
                        graph.Tenant.Id, RealtimeSubscriptionType.User, issued.UserId)).SessionId);
                    await Task.Delay(TimeSpan.FromSeconds(2), deadline.Token);
                    Assert.Equal(WebSocketState.Open, socket.State);

                    // Persisted revision rotation, rather than the feature
                    // switch or fixture abort, invalidates the old session.
                    await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                        UPDATE federated_identity_connections SET "Enabled"=false WHERE "Id"=@id;
                        UPDATE federated_identity_connections SET "Enabled"=true WHERE "Id"=@id;
                        """, ("id", graph.ConnectionId));
                    await wire.AssertServerClosedWithoutDeliveryAsync()
                        .WaitAsync(TimeSpan.FromSeconds(25), deadline.Token);
                    await AwaitMonitorCleanupAsync(monitor, registry, graph, issued, deadline.Token);
                    using var rejected = await existing.GetAsync("/api/auth/host-test", deadline.Token);
                    Assert.Equal(HttpStatusCode.Unauthorized, rejected.StatusCode);
                    Assert.Equal(0, disabled.Provider.ExchangeCount);
                }

                // Restoring initiation and the same key ring must not
                // resurrect old session authority.
                await using var restored = await OidcTestHost.CreateAsync(database, graph,
                    new LiveRealtimeClock { MonitorEnabled = true, DispatchEnabled = false }, keyRing);
                using var stale = restored.CreateBrowser(CopyCanonicalCookie(issuedCookie));
                using (var rejected = await stale.GetAsync("/api/auth/host-test", deadline.Token))
                    Assert.Equal(HttpStatusCode.Unauthorized, rejected.StatusCode);
                Assert.Equal(0, restored.Provider.ExchangeCount);
                using var fresh = restored.CreateBrowser();
                Assert.True((await fresh.GetFromJsonAsync<HostAvailability>(
                    "/host-test/google-availability", deadline.Token))!.Available);
                var renewed = await SignInForMonitorAsync(restored, fresh, null);
                Assert.Equal(issued.UserId, renewed.UserId);
                Assert.NotEqual(issued.SessionId, renewed.SessionId);
                Assert.Equal(1, restored.Provider.ExchangeCount);
                var persisted = await CaptureAuthorityObservationStateAsync(database);
                Assert.Equal(2, persisted.Sessions.Length);
                Assert.Contains(persisted.Sessions, session => session.Id == issued.SessionId);
                Assert.Contains(persisted.Sessions, session => session.Id == renewed.SessionId);
                Assert.Equal(1L, await CountLinksAsync(database));
                using var staleAgain = restored.CreateBrowser(CopyCanonicalCookie(issuedCookie));
                using var stillRejected = await staleAgain.GetAsync("/api/auth/host-test", deadline.Token);
                Assert.Equal(HttpStatusCode.Unauthorized, stillRejected.StatusCode);
            }
            finally
            {
                keyRing.Delete(recursive: true);
            }
        });
}
