using System.Diagnostics;
using System.Net;
using System.Net.WebSockets;
using System.Text.Json;
using Coglatas.Application.Auth;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Realtime;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Web.Realtime;
using Microsoft.Extensions.DependencyInjection;

namespace Coglatas.Tests.PostgreSql;

public sealed partial class FederatedIdentityPostgreSqlTests
{
    [PostgreSqlFact]
    public Task LiveMonitorCapacityRejectsOverflowAndClosesEveryIdleSocketAfterRevision() =>
        WithDatabase(async database =>
        {
            var reportPath = Environment.GetEnvironmentVariable("COGLATAS_OIDC_LIVE_CAPACITY_REPORT");
            Assert.False(string.IsNullOrWhiteSpace(reportPath));
            Assert.True(Path.IsPathFullyQualified(reportPath!));
            using var deadline = new CancellationTokenSource(TimeSpan.FromMinutes(3));
            var graph = await SeedAsync(database, now: DateTimeOffset.UtcNow);
            var metrics = new LiveCapacityMetrics();
            await using var host = await OidcTestHost.CreateAsync(database, graph,
                new LiveRealtimeClock { MonitorEnabled = true, DispatchEnabled = false, CapacityMetrics = metrics });
            using var browser = host.CreateBrowser();
            var identity = await SignInForMonitorAsync(host, browser, Token);
            await AssertCommittedAsync(database, graph, identity.UserId);

            var monitor = host.Services.GetRequiredService<FederatedRealtimeSessionMonitor>();
            var registry = host.Services.GetRequiredService<HubSubscriptionRegistry>();
            var diagnostics = host.Services.GetRequiredService<RealtimeDiagnostics>();
            var capacity = FederatedRealtimeSessionMonitor.Capacity;
            Assert.Equal(128, capacity);
            var sockets = new List<ClientWebSocket>(capacity);
            var wires = new List<LiveSignalRWire>(capacity);
            var admission = Stopwatch.StartNew();
            var heartbeat = Stopwatch.StartNew();
            try
            {
                // Four concurrent loopback admissions per batch, one actual
                // federated session across 128 tabs. No external target, clock
                // advancement, fixture abort, or outbox traffic.
                for (var offset = 0; offset < capacity; offset += 4)
                {
                    var batch = Enumerable.Range(offset, Math.Min(4, capacity - offset))
                        .Select(_ => new ClientWebSocket()).ToArray();
                    sockets.AddRange(batch);
                    var connected = await Task.WhenAll(batch.Select(socket =>
                        ConnectMonitorSocketAsync(socket, browser, deadline.Token)));
                    wires.AddRange(connected);
                    Assert.Equal(wires.Count, monitor.TrackedCount);
                    if (heartbeat.Elapsed >= TimeSpan.FromSeconds(3))
                    {
                        await Task.WhenAll(wires.Select(wire => wire.SendAsync("""{"type":6}""")));
                        heartbeat.Restart();
                    }
                }
                admission.Stop();
                Assert.Equal(capacity, registry.GetForTarget(graph.Tenant.Id,
                    RealtimeSubscriptionType.User, identity.UserId).Count);
                Assert.All(sockets, socket => Assert.Equal(WebSocketState.Open, socket.State));
                Assert.Equal(1, host.Provider.ExchangeCount);

                // Real server scheduler, real PostgreSQL. Require at least a
                // capacity-sized set of successful refresh observations while
                // every transport remains physically open. This counts actual
                // authority calls, not a guessed query count or an SLA.
                var readers = wires.Select(wire => wire.AssertServerClosedWithoutDeliveryAsync()).ToArray();
                var healthyBefore = metrics.Valid;
                var healthy = Stopwatch.StartNew();
                while (metrics.Valid - healthyBefore < capacity || healthy.Elapsed < TimeSpan.FromSeconds(10))
                {
                    Assert.True(healthy.Elapsed < TimeSpan.FromSeconds(40), "Healthy sweep budget exceeded.");
                    Assert.All(readers, reader => Assert.False(reader.IsCompleted, "Socket terminated during valid authority."));
                    Assert.Equal(capacity, monitor.TrackedCount);
                    await Task.WhenAll(wires.Select(wire => wire.SendAsync("""{"type":6}""")));
                    await Task.Delay(TimeSpan.FromSeconds(2), deadline.Token);
                }
                healthy.Stop();
                Assert.Equal(0, metrics.Invalid);
                Assert.Equal(capacity, monitor.TrackedCount);
                Assert.All(readers, reader => Assert.False(reader.IsCompleted));

                var denials = diagnostics.Snapshot().SubscriptionDenialCount;
                using (var excess = new ClientWebSocket())
                {
                    excess.Options.SetRequestHeader("Origin", HostOrigin);
                    await excess.ConnectAsync(new Uri("wss://portal.example.test/hubs/app"), browser, deadline.Token);
                    var wire = new LiveSignalRWire(excess, deadline.Token);
                    try
                    {
                        await wire.SendAsync("""{"protocol":"json","version":1}""");
                        using var handshake = await wire.ReadAsync().WaitAsync(TimeSpan.FromSeconds(10), deadline.Token);
                        if (handshake is not null)
                        {
                            Assert.Empty(handshake.RootElement.EnumerateObject());
                            await wire.AssertServerClosedWithoutDeliveryAsync().WaitAsync(TimeSpan.FromSeconds(10), deadline.Token);
                        }
                    }
                    catch (WebSocketException exception) when (
                        exception.WebSocketErrorCode == WebSocketError.ConnectionClosedPrematurely &&
                        !deadline.IsCancellationRequested)
                    {
                        // The monitored hub may abort before a graceful close.
                        // The server denial counter below is mandatory evidence.
                    }
                }
                Assert.Equal(denials + 1, diagnostics.Snapshot().SubscriptionDenialCount);
                Assert.Equal(capacity, monitor.TrackedCount);
                Assert.Equal(capacity, registry.GetForTarget(graph.Tenant.Id,
                    RealtimeSubscriptionType.User, identity.UserId).Count);
                Assert.All(readers, reader => Assert.False(reader.IsCompleted));

                // Refresh client keepalives immediately before revocation.
                // The transport deadline is less than the default client idle
                // timeout, so an idle timeout is not a valid closure result.
                await Task.WhenAll(wires.Select(wire => wire.SendAsync("""{"type":6}""")));
                var revocation = Stopwatch.StartNew();
                await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                    UPDATE federated_identity_connections SET "Enabled"=false WHERE "Id"=@id;
                    UPDATE federated_identity_connections SET "Enabled"=true WHERE "Id"=@id;
                    """, ("id", graph.ConnectionId));
                await Task.WhenAll(readers).WaitAsync(TimeSpan.FromSeconds(25), deadline.Token);
                revocation.Stop();
                using var cleanup = CancellationTokenSource.CreateLinkedTokenSource(deadline.Token);
                cleanup.CancelAfter(TimeSpan.FromSeconds(10));
                while (monitor.TrackedCount != 0 || registry.GetForTarget(graph.Tenant.Id,
                           RealtimeSubscriptionType.User, identity.UserId).Count != 0)
                    await Task.Delay(50, cleanup.Token);

                Assert.Equal(capacity, metrics.Invalid);
                Assert.InRange(metrics.Peak, 1, FederatedRealtimeSessionMonitor.MaximumConcurrentReads);
                using var denied = await browser.GetAsync("/api/auth/host-test", deadline.Token);
                Assert.Equal(HttpStatusCode.Unauthorized, denied.StatusCode);
                var receipt = new
                {
                    schemaVersion = 1,
                    scope = "synthetic-single-session-actual-loopback-websockets-real-postgresql",
                    capacity,
                    admitted = wires.Count,
                    overflowDenied = 1,
                    distinctSessions = 1,
                    healthyObservations = metrics.Valid - healthyBefore,
                    invalidObservations = metrics.Invalid,
                    peakConcurrent = metrics.Peak,
                    physicallyClosed = readers.Length,
                    trackedAfter = monitor.TrackedCount,
                    subscriptionsAfter = registry.GetForTarget(graph.Tenant.Id,
                        RealtimeSubscriptionType.User, identity.UserId).Count,
                    admissionMs = admission.Elapsed.TotalMilliseconds,
                    healthyWindowMs = healthy.Elapsed.TotalMilliseconds,
                    revocationClosureMs = revocation.Elapsed.TotalMilliseconds,
                    providerNetwork = false,
                    productionCapacityQualified = false
                };
                Directory.CreateDirectory(Path.GetDirectoryName(reportPath!)!);
                await File.WriteAllTextAsync(reportPath!, JsonSerializer.Serialize(receipt), deadline.Token);
            }
            finally
            {
                deadline.Cancel();
                foreach (var socket in sockets)
                    socket.Dispose();
            }
        });

    private sealed class LiveCapacityMetrics
    {
        private int _active;
        private int _peak;
        private int _valid;
        private int _invalid;

        public int Peak => Volatile.Read(ref _peak);
        public int Valid => Volatile.Read(ref _valid);
        public int Invalid => Volatile.Read(ref _invalid);

        public void Enter()
        {
            var active = Interlocked.Increment(ref _active);
            int peak;
            do
            {
                peak = Volatile.Read(ref _peak);
                if (active <= peak) break;
            } while (Interlocked.CompareExchange(ref _peak, active, peak) != peak);
        }

        public void Record(bool valid)
        {
            if (valid) Interlocked.Increment(ref _valid);
            else Interlocked.Increment(ref _invalid);
        }

        public void Exit() => Interlocked.Decrement(ref _active);
    }

    private sealed class LiveCapacityAuthority(IReadOnlySessionAuthority authority, LiveCapacityMetrics metrics)
        : IReadOnlySessionAuthority
    {
        public async Task<SessionAuthorityObservation> InspectAsync(
            Guid userId, Guid sessionId, Guid tenantId, CancellationToken cancellationToken = default)
        {
            metrics.Enter();
            try
            {
                var observation = await authority.InspectAsync(userId, sessionId, tenantId, cancellationToken);
                metrics.Record(observation.Validation.IsValid);
                return observation;
            }
            finally
            {
                metrics.Exit();
            }
        }
    }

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

}
