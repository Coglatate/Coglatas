using System.Diagnostics;
using System.Net;
using System.Net.Http.Json;
using System.Net.WebSockets;
using System.Text.Json;
using Coglatas.Domain.Enums;
using Coglatas.Web.Realtime;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Coglatas.Tests.PostgreSql;

public sealed partial class FederatedIdentityPostgreSqlTests
{
    // Verification-only orchestration. The child is a separately launched
    // VSTest testhost, with its own process, Kestrel listener, DI and monitor.
    // Neither the synthetic provider nor any private fixture files are published.
    private const string WorkerPrefix = "COGLATAS_OIDC_PROCESS_";

    [PostgreSqlFact]
    public Task SeparateProcessHostsShareCanonicalSessionAndObservePersistedRevocation() =>
        WithDatabase(async database =>
        {
            Assert.Null(Environment.GetEnvironmentVariable(WorkerPrefix + "CONTROL"));
            var graph = await SeedAsync(database, now: DateTimeOffset.UtcNow);
            var root = Directory.CreateTempSubdirectory("coglatas-oidc-process-");
            try
            {
                using var deadline = new CancellationTokenSource(TimeSpan.FromMinutes(4));
                var ring = root.CreateSubdirectory("shared-keys");
                HostIdentity identity;
                Cookie issued;
                var jar = new CookieContainer();
                await using (var issuer = await OidcTestHost.CreateAsync(database, graph,
                    new LiveRealtimeClock { MonitorEnabled = true, DispatchEnabled = false }, ring))
                {
                    using var browser = issuer.CreateBrowser(jar);
                    identity = await SignInForMonitorAsync(issuer, browser, Token);
                    await AssertCommittedAsync(database, graph, identity.UserId);
                    Assert.Equal(1, issuer.Provider.ExchangeCount);
                    issued = Assert.Single(jar.GetCookies(new Uri(HostOrigin)).Cast<Cookie>(),
                        cookie => cookie.Name == ".Coglatas.Auth");
                    Assert.True(issued.Secure);
                    Assert.True(issued.HttpOnly);
                    Assert.NotEmpty(ring.EnumerateFiles("key-*.xml"));
                }

                // Independent process without the issuing key ring: deny the
                // authentic cookie, even though the persisted session is active.
                await using (var unrelated = await ProcessWorker.StartAsync(root, root.CreateSubdirectory("unrelated-keys"),
                    database, graph, deadline.Token))
                {
                    using var browser = unrelated.CreateBrowser(issued);
                    using var denied = await browser.GetAsync("/api/auth/host-test", deadline.Token);
                    Assert.Equal(HttpStatusCode.Unauthorized, denied.StatusCode);
                    await unrelated.StopAsync(deadline.Token);
                }

                await using (var hostA = await ProcessWorker.StartAsync(root, ring, database, graph, deadline.Token))
                await using (var hostB = await ProcessWorker.StartAsync(root, ring, database, graph, deadline.Token))
                {
                    Assert.NotEqual(Environment.ProcessId, hostA.Pid);
                    Assert.NotEqual(Environment.ProcessId, hostB.Pid);
                    Assert.NotEqual(hostA.Pid, hostB.Pid);
                    Assert.NotEqual(hostA.Port, hostB.Port);
                    hostA.AssertLive();
                    hostB.AssertLive();

                    using var browserA = hostA.CreateBrowser(issued);
                    using var browserB = hostB.CreateBrowser(issued);
                    await AssertSharedCookieIdentityAsync(browserA, identity, deadline.Token);
                    await AssertSharedCookieIdentityAsync(browserB, identity, deadline.Token);
                    using var socketA = new ClientWebSocket();
                    using var socketB = new ClientWebSocket();
                    var wireA = await ConnectMonitorSocketAsync(socketA, browserA, deadline.Token);
                    var wireB = await ConnectMonitorSocketAsync(socketB, browserB, deadline.Token);

                    // A bounded positive idle observation. Keep both pending
                    // receives alive; no client cancellation can manufacture
                    // the later server-side transport closure.
                    var closureA = wireA.AssertServerClosedWithoutDeliveryAsync();
                    var closureB = wireB.AssertServerClosedWithoutDeliveryAsync();
                    await Task.WhenAny(closureA, closureB, Task.Delay(TimeSpan.FromSeconds(2), deadline.Token));
                    Assert.False(closureA.IsCompleted);
                    Assert.False(closureB.IsCompleted);
                    Assert.Equal(WebSocketState.Open, socketA.State);
                    Assert.Equal(WebSocketState.Open, socketB.State);
                    hostA.AssertLive();
                    hostB.AssertLive();

                    var before = await CaptureAuthorityObservationStateAsync(database);
                    Assert.Equal(identity.SessionId, Assert.Single(before.Sessions).Id);
                    await using (var scope = CreateScope(database, graph.Tenant, DateTimeOffset.UtcNow))
                    {
                        var revoked = await scope.Sessions.RevokeSessionAsync(identity.SessionId, null,
                            "Synthetic separate-process verification", deadline.Token);
                        Assert.True(revoked.IsSuccess, revoked.Error);
                    }

                    // Do not stop either worker, send a Hub invocation, or
                    // cancel the receive before both observed transport closes.
                    await Task.WhenAll(closureA, closureB).WaitAsync(TimeSpan.FromSeconds(25), deadline.Token);
                    hostA.AssertLive();
                    hostB.AssertLive();
                    using (var deniedA = await browserA.GetAsync("/api/auth/host-test", deadline.Token))
                        Assert.Equal(HttpStatusCode.Unauthorized, deniedA.StatusCode);
                    using (var deniedB = await browserB.GetAsync("/api/auth/host-test", deadline.Token))
                        Assert.Equal(HttpStatusCode.Unauthorized, deniedB.StatusCode);

                    var after = await CaptureAuthorityObservationStateAsync(database);
                    var persisted = Assert.Single(after.Sessions);
                    Assert.Equal(identity.SessionId, persisted.Id);
                    Assert.NotNull(persisted.RevokedAt);
                    Assert.Equal(Assert.Single(before.Sessions).ExpiresAt, persisted.ExpiresAt);
                    Assert.Equal(1L, await CountLinksAsync(database));

                    // Normal child completion also requires monitor/registry
                    // cleanup and zero synthetic provider exchanges.
                    await hostA.StopAsync(deadline.Token);
                    await hostB.StopAsync(deadline.Token);
                }

                await using (var replacement = await ProcessWorker.StartAsync(root, ring, database, graph, deadline.Token))
                {
                    using var browser = replacement.CreateBrowser(issued);
                    using var denied = await browser.GetAsync("/api/auth/host-test", deadline.Token);
                    Assert.Equal(HttpStatusCode.Unauthorized, denied.StatusCode);
                    await replacement.StopAsync(deadline.Token);
                }

                var final = await CaptureAuthorityObservationStateAsync(database);
                Assert.Equal(identity.SessionId, Assert.Single(final.Sessions).Id);
                Assert.NotNull(Assert.Single(final.Sessions).RevokedAt);
                Console.WriteLine("OIDC_SEPARATE_PROCESS canonical_cookie independent_processes idle_close restart_denial cleanup");
            }
            finally
            {
                root.Delete(recursive: true);
            }
        });

    [PostgreSqlFact]
    public Task SeparateProcessLossPreservesLiveSiblingAndReplacementUntilConnectionRevisionChanges() =>
        WithDatabase(async database =>
        {
            Assert.Null(Environment.GetEnvironmentVariable(WorkerPrefix + "CONTROL"));
            var graph = await SeedAsync(database, now: DateTimeOffset.UtcNow);
            var root = Directory.CreateTempSubdirectory("coglatas-oidc-process-failover-");
            try
            {
                using var deadline = new CancellationTokenSource(TimeSpan.FromMinutes(4));
                var ring = root.CreateSubdirectory("shared-keys");
                var jar = new CookieContainer();
                HostIdentity identity;
                Cookie issued;
                await using (var issuer = await OidcTestHost.CreateAsync(database, graph,
                    new LiveRealtimeClock { MonitorEnabled = true, DispatchEnabled = false }, ring))
                {
                    using var browser = issuer.CreateBrowser(jar);
                    identity = await SignInForMonitorAsync(issuer, browser, Token);
                    await AssertCommittedAsync(database, graph, identity.UserId);
                    Assert.Equal(1, issuer.Provider.ExchangeCount);
                    issued = Assert.Single(jar.GetCookies(new Uri(HostOrigin)).Cast<Cookie>(),
                        cookie => cookie.Name == ".Coglatas.Auth");
                    Assert.NotEmpty(ring.EnumerateFiles("key-*.xml"));
                }

                await using var lost = await ProcessWorker.StartAsync(root, ring, database, graph, deadline.Token);
                await using var survivor = await ProcessWorker.StartAsync(root, ring, database, graph, deadline.Token);
                Assert.NotEqual(lost.Pid, survivor.Pid);
                Assert.NotEqual(lost.Port, survivor.Port);
                using var lostBrowser = lost.CreateBrowser(issued);
                using var survivingBrowser = survivor.CreateBrowser(issued);
                await AssertSharedCookieIdentityAsync(lostBrowser, identity, deadline.Token);
                await AssertSharedCookieIdentityAsync(survivingBrowser, identity, deadline.Token);
                using var lostSocket = new ClientWebSocket();
                using var survivingSocket = new ClientWebSocket();
                var lostWire = await ConnectMonitorSocketAsync(lostSocket, lostBrowser, deadline.Token);
                var survivingWire = await ConnectMonitorSocketAsync(survivingSocket, survivingBrowser, deadline.Token);

                var lostClosure = lostWire.AssertServerClosedWithoutDeliveryAsync();
                await Task.WhenAny(lostClosure, Task.Delay(TimeSpan.FromSeconds(2), deadline.Token));
                Assert.False(lostClosure.IsCompleted);
                Assert.Equal(WebSocketState.Open, lostSocket.State);
                Assert.Equal(WebSocketState.Open, survivingSocket.State);
                lost.AssertLive();
                survivor.AssertLive();
                var before = await CaptureAuthorityObservationStateAsync(database);
                Assert.Equal(identity.SessionId, Assert.Single(before.Sessions).Id);
                Assert.Null(Assert.Single(before.Sessions).RevokedAt);

                // Deliberately terminate only the owned, isolated worker
                // process tree. This is transport loss, not identity revocation.
                await lost.TerminateForFixtureAsync(deadline.Token);
                await lostClosure.WaitAsync(TimeSpan.FromSeconds(15), deadline.Token);
                survivor.AssertLive();
                await AssertSharedCookieIdentityAsync(survivingBrowser, identity, deadline.Token);
                await survivingWire.SendAsync("""{"type":1,"invocationId":"after-peer-loss","target":"SubscribeUser","arguments":[]}""");
                await survivingWire.AssertSubscribedAsync("after-peer-loss");

                await using var replacement = await ProcessWorker.StartAsync(root, ring, database, graph, deadline.Token);
                Assert.NotEqual(survivor.Pid, replacement.Pid);
                Assert.NotEqual(survivor.Port, replacement.Port);
                using var replacementBrowser = replacement.CreateBrowser(issued);
                await AssertSharedCookieIdentityAsync(replacementBrowser, identity, deadline.Token);
                using var replacementSocket = new ClientWebSocket();
                var replacementWire = await ConnectMonitorSocketAsync(replacementSocket, replacementBrowser, deadline.Token);

                var afterFailover = Assert.Single((await CaptureAuthorityObservationStateAsync(database)).Sessions);
                Assert.Equal(identity.SessionId, afterFailover.Id);
                Assert.Equal(Assert.Single(before.Sessions).ExpiresAt, afterFailover.ExpiresAt);
                Assert.Null(afterFailover.RevokedAt);
                Assert.Equal(1L, await CountLinksAsync(database));

                var survivingClosure = survivingWire.AssertServerClosedWithoutDeliveryAsync();
                var replacementClosure = replacementWire.AssertServerClosedWithoutDeliveryAsync();
                await Task.WhenAny(survivingClosure, replacementClosure,
                    Task.Delay(TimeSpan.FromSeconds(2), deadline.Token));
                Assert.False(survivingClosure.IsCompleted);
                Assert.False(replacementClosure.IsCompleted);
                Assert.Equal(WebSocketState.Open, survivingSocket.State);
                Assert.Equal(WebSocketState.Open, replacementSocket.State);

                // Rotate persisted authority without stopping either live
                // process, calling a Hub method or cancelling its pending receive.
                await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                    UPDATE federated_identity_connections SET "Enabled"=false WHERE "Id"=@id;
                    UPDATE federated_identity_connections SET "Enabled"=true WHERE "Id"=@id;
                    """, ("id", graph.ConnectionId));
                Assert.NotEqual(graph.Revision, await ReadRevisionAsync(database, graph.ConnectionId));
                await Task.WhenAll(survivingClosure, replacementClosure)
                    .WaitAsync(TimeSpan.FromSeconds(25), deadline.Token);
                survivor.AssertLive();
                replacement.AssertLive();
                using (var denied = await survivingBrowser.GetAsync("/api/auth/host-test", deadline.Token))
                    Assert.Equal(HttpStatusCode.Unauthorized, denied.StatusCode);
                using (var denied = await replacementBrowser.GetAsync("/api/auth/host-test", deadline.Token))
                    Assert.Equal(HttpStatusCode.Unauthorized, denied.StatusCode);
                var final = Assert.Single((await CaptureAuthorityObservationStateAsync(database)).Sessions);
                Assert.Equal(identity.SessionId, final.Id);
                Assert.Equal(afterFailover.ExpiresAt, final.ExpiresAt);
                Assert.Equal(1L, await CountLinksAsync(database));
                await survivor.StopAsync(deadline.Token);
                await replacement.StopAsync(deadline.Token);
                Console.WriteLine("OIDC_SEPARATE_PROCESS_FAILOVER peer_loss surviving_subscription replacement_cookie revision_close cleanup");
            }
            finally
            {
                root.Delete(recursive: true);
            }
        });

    // This case is excluded from the outer suite. It is run only by the
    // explicit child VSTest filter, never with an ambient production database.
    [Fact]
    public async Task RunSeparateProcessHost()
    {
        string Required(string name) =>
            Environment.GetEnvironmentVariable(WorkerPrefix + name)
            ?? throw new InvalidOperationException("Missing isolated worker context.");
        var control = new DirectoryInfo(Required("CONTROL"));
        var ring = new DirectoryInfo(Required("RING"));
        Assert.True(control.Exists && ring.Exists);
        Assert.Equal(control.Parent!.FullName, ring.Parent!.FullName);
        Assert.NotEqual(int.Parse(Required("PARENT_PID"), System.Globalization.CultureInfo.InvariantCulture), Environment.ProcessId);
        var database = Required("DATABASE");
        var tenantId = Guid.Parse(Required("TENANT"));
        var inviterId = Guid.Parse(Required("INVITER"));
        var inviteId = Guid.Parse(Required("INVITE"));
        var connectionId = Guid.Parse(Required("CONNECTION"));
        using var deadline = new CancellationTokenSource(TimeSpan.FromMinutes(3));
        Graph graph;
        HostIdentity identity;
        await using (var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database))
        {
            var tenant = await db.Tenants.SingleAsync(t => t.Id == tenantId, deadline.Token);
            var inviter = await db.Users.SingleAsync(u => u.Id == inviterId, deadline.Token);
            var invite = await db.Invites.SingleAsync(i => i.Id == inviteId, deadline.Token);
            graph = new Graph(tenant, inviter, invite, connectionId, await ReadRevisionAsync(database, connectionId));
            var session = await db.Sessions.SingleAsync(deadline.Token);
            identity = new HostIdentity(session.UserId, session.Id, SystemRole.User.ToString());
        }

        await using (var host = await OidcTestHost.CreateAsync(database, graph,
            new LiveRealtimeClock { MonitorEnabled = true, DispatchEnabled = false }, ring))
        {
            var ready = new WorkerReady(Environment.ProcessId, host.Port, host.CertificateBase64);
            var readyTemp = Path.Combine(control.FullName, "ready.tmp");
            await File.WriteAllTextAsync(readyTemp, JsonSerializer.Serialize(ready), deadline.Token);
            File.Move(readyTemp, Path.Combine(control.FullName, "ready.json"));
            while (!File.Exists(Path.Combine(control.FullName, "stop")))
                await Task.Delay(50, deadline.Token);

            await AwaitMonitorCleanupAsync(host.Services.GetRequiredService<FederatedRealtimeSessionMonitor>(),
                host.Services.GetRequiredService<HubSubscriptionRegistry>(), graph, identity, deadline.Token);
            Assert.Equal(0, host.Provider.ExchangeCount);
        }
        // This marker is written only after normal host disposal and assertions.
        await File.WriteAllTextAsync(Path.Combine(control.FullName, "done"),
            Environment.ProcessId.ToString(System.Globalization.CultureInfo.InvariantCulture), deadline.Token);
    }

    private sealed record WorkerReady(int Pid, int Port, string CertificateBase64);

    private sealed class ProcessWorker(Process process, DirectoryInfo control) : IAsyncDisposable
    {
        private readonly Task _stdout = process.StandardOutput.BaseStream.CopyToAsync(Stream.Null);
        private readonly Task _stderr = process.StandardError.BaseStream.CopyToAsync(Stream.Null);
        private WorkerReady? _ready;
        public int Pid => _ready!.Pid;
        public int Port => _ready!.Port;

        public static async Task<ProcessWorker> StartAsync(DirectoryInfo root, DirectoryInfo ring,
            string database, Graph graph, CancellationToken cancellationToken)
        {
            var control = root.CreateSubdirectory("worker-" + Guid.NewGuid().ToString("N"));
            var info = new ProcessStartInfo("dotnet")
            {
                UseShellExecute = false,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                CreateNoWindow = true,
                WorkingDirectory = AppContext.BaseDirectory
            };
            info.ArgumentList.Add("vstest");
            info.ArgumentList.Add(typeof(FederatedIdentityPostgreSqlTests).Assembly.Location);
            info.ArgumentList.Add("/TestCaseFilter:FullyQualifiedName=Coglatas.Tests.PostgreSql.FederatedIdentityPostgreSqlTests.RunSeparateProcessHost");
            info.ArgumentList.Add("/ResultsDirectory:" + control.FullName);
            info.Environment[WorkerPrefix + "CONTROL"] = control.FullName;
            info.Environment[WorkerPrefix + "RING"] = ring.FullName;
            info.Environment[WorkerPrefix + "DATABASE"] = database;
            info.Environment[WorkerPrefix + "TENANT"] = graph.Tenant.Id.ToString("D");
            info.Environment[WorkerPrefix + "INVITER"] = graph.Inviter.Id.ToString("D");
            info.Environment[WorkerPrefix + "INVITE"] = graph.Invite.Id.ToString("D");
            info.Environment[WorkerPrefix + "CONNECTION"] = graph.ConnectionId.ToString("D");
            info.Environment[WorkerPrefix + "PARENT_PID"] = Environment.ProcessId.ToString(System.Globalization.CultureInfo.InvariantCulture);
            var process = Process.Start(info) ?? throw new InvalidOperationException("Isolated test process did not start.");
            var worker = new ProcessWorker(process, control);
            try
            {
                using var startup = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
                startup.CancelAfter(TimeSpan.FromSeconds(60));
                var file = Path.Combine(control.FullName, "ready.json");
                while (!File.Exists(file))
                {
                    Assert.False(process.HasExited, "Worker exited before readiness.");
                    await Task.Delay(50, startup.Token);
                }
                worker._ready = JsonSerializer.Deserialize<WorkerReady>(await File.ReadAllTextAsync(file, startup.Token));
                Assert.NotNull(worker._ready);
                Assert.InRange(worker.Port, 1, 65535);
                Assert.NotEmpty(Convert.FromBase64String(worker._ready.CertificateBase64));
                worker.AssertLive();
                return worker;
            }
            catch
            {
                await worker.DisposeAsync();
                throw;
            }
        }

        public void AssertLive()
        {
            Assert.False(process.HasExited, "Worker runner exited unexpectedly.");
            using var actualHost = Process.GetProcessById(Pid);
            Assert.False(actualHost.HasExited, "Kestrel testhost exited unexpectedly.");
        }

        public HttpClient CreateBrowser(Cookie issued) => OidcTestHost.CreatePinnedBrowser(
            Port, Convert.FromBase64String(_ready!.CertificateBase64), CopyCanonicalCookie(issued));

        public async Task TerminateForFixtureAsync(CancellationToken cancellationToken)
        {
            AssertLive();
            using var actualHost = Process.GetProcessById(Pid);
            // Only the process started by this fixture, never an external PID
            // or an application host supplied through configuration.
            process.Kill(entireProcessTree: true);
            await process.WaitForExitAsync(cancellationToken).WaitAsync(TimeSpan.FromSeconds(15), cancellationToken);
            await actualHost.WaitForExitAsync(cancellationToken).WaitAsync(TimeSpan.FromSeconds(15), cancellationToken);
            Assert.True(process.HasExited);
            Assert.True(actualHost.HasExited);
            Assert.False(File.Exists(Path.Combine(control.FullName, "done")));
            await Task.WhenAll(_stdout, _stderr).WaitAsync(TimeSpan.FromSeconds(10), cancellationToken);
        }

        public async Task StopAsync(CancellationToken cancellationToken)
        {
            AssertLive();
            await File.WriteAllTextAsync(Path.Combine(control.FullName, "stop"), "", cancellationToken);
            await process.WaitForExitAsync(cancellationToken).WaitAsync(TimeSpan.FromSeconds(30), cancellationToken);
            Assert.Equal(0, process.ExitCode);
            var done = await File.ReadAllTextAsync(Path.Combine(control.FullName, "done"), cancellationToken);
            Assert.Equal(Pid.ToString(System.Globalization.CultureInfo.InvariantCulture), done);
            await Task.WhenAll(_stdout, _stderr).WaitAsync(TimeSpan.FromSeconds(10), cancellationToken);
        }

        public async ValueTask DisposeAsync()
        {
            try
            {
                if (!process.HasExited)
                {
                    process.Kill(entireProcessTree: true);
                    await process.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(15));
                }
                await Task.WhenAll(_stdout, _stderr).WaitAsync(TimeSpan.FromSeconds(10));
            }
            finally
            {
                process.Dispose();
            }
        }
    }
}
