using System.Net;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using Coglatas.Application.Auth;
using Coglatas.Application.Common;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Common.Tenancy;
using Coglatas.Application.Realtime;
using Coglatas.Domain.Enums;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Tests.Realtime;
using Coglatas.Web.Realtime;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Coglatas.Tests.PostgreSql;

public sealed partial class FederatedIdentityPostgreSqlTests
{
    [PostgreSqlFact]
    public Task LiveFederatedSocketDeniesDeliveryAfterAbsoluteExpiry() =>
        VerifyLiveFederatedSocketAsync(expire: true);

    [PostgreSqlFact]
    public Task LiveFederatedSocketDeniesDeliveryAfterConnectionRevision() =>
        VerifyLiveFederatedSocketAsync(expire: false);

    // Baseline observation only: these cases intentionally distinguish
    // ordinary delivery denial from autonomous physical socket termination.
    [PostgreSqlFact]
    public Task BaselineIdleFederatedSocketRemainsOpenAfterAbsoluteExpiry() =>
        VerifyLiveFederatedSocketAsync(expire: true, observeIdle: true);

    [PostgreSqlFact]
    public Task BaselineIdleFederatedSocketRemainsOpenAfterConnectionRevision() =>
        VerifyLiveFederatedSocketAsync(expire: false, observeIdle: true);

    [PostgreSqlFact]
    public Task MonitoredIdleFederatedSocketClosesAfterAbsoluteExpiry() =>
        VerifyLiveFederatedSocketAsync(expire: true, monitor: true);

    [PostgreSqlFact]
    public Task MonitoredIdleFederatedSocketClosesAfterConnectionRevision() =>
        VerifyLiveFederatedSocketAsync(expire: false, monitor: true);

    private static Task VerifyLiveFederatedSocketAsync(bool expire, bool observeIdle = false, bool monitor = false) =>
        WithDatabase(async database =>
        {
            var graph = await SeedAsync(database, now: DateTimeOffset.UtcNow);
            var clock = new LiveRealtimeClock { MonitorEnabled = monitor };
            await using var host = await OidcTestHost.CreateAsync(database, graph, clock);
            using var browser = host.CreateBrowser();
            var challenge = await StartChallengeAsync(browser, host.Provider, Token);
            using (var callback = await browser.GetAsync(challenge.Callback))
            {
                Assert.Equal(HttpStatusCode.Redirect, callback.StatusCode);
                Assert.Equal(HostSuccessPath, callback.Headers.Location?.OriginalString);
                host.AssertBoundedCookie(callback);
            }

            var identity = await browser.GetFromJsonAsync<HostIdentity>("/api/auth/host-test");
            Assert.NotNull(identity);
            Assert.NotEqual(Guid.Empty, identity.SessionId);
            await AssertCommittedAsync(database, graph, identity.UserId);

            // The actual canonical HTTPS cookie, real Kestrel WebSocket transport,
            // production AppHub, persisted session validator and hosted outbox
            // dispatcher participate. Only resource admission and flags are fixtures.
            using var socket = new ClientWebSocket();
            socket.Options.SetRequestHeader("Origin", HostOrigin);
            using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(90));
            await socket.ConnectAsync(new Uri("wss://portal.example.test/hubs/app"), browser, deadline.Token);
            var wire = new LiveSignalRWire(socket, deadline.Token);
            await wire.SendAsync("""{"protocol":"json","version":1}""");
            using (var handshake = await wire.ReadAsync())
            {
                Assert.NotNull(handshake);
                Assert.Empty(handshake.RootElement.EnumerateObject());
            }

            await wire.SendAsync("""{"type":1,"invocationId":"active","target":"SubscribeUser","arguments":[]}""");
            await wire.AssertSubscribedAsync("active");
            var registry = host.Services.GetRequiredService<HubSubscriptionRegistry>();
            var subscription = Assert.Single(registry.GetForTarget(graph.Tenant.Id, RealtimeSubscriptionType.User, identity.UserId));
            Assert.Equal(identity.SessionId, subscription.SessionId);

            var positive = await QueueLiveEventAsync(database, graph, identity.UserId);
            await wire.AssertDeliveredAsync(positive);
            Assert.Null((await AwaitLiveDispatchAsync(database, positive, deadline.Token)).LastErrorCode);

            var authorityMonitor = host.Services.GetRequiredService<FederatedRealtimeSessionMonitor>();
            Assert.Equal(monitor ? 1 : 0, authorityMonitor.TrackedCount);
            if (monitor)
            {
                // Confirm this is a healthy idle connection before invalidation.
                // No additional Hub invocation or artificial transport closure.
                await Task.Delay(TimeSpan.FromSeconds(2), deadline.Token);
                Assert.Equal(WebSocketState.Open, socket.State);
                Assert.Equal(1, authorityMonitor.TrackedCount);
                Assert.Null((await AwaitLiveDispatchAsync(database, positive, deadline.Token)).LastErrorCode);
            }

            if (expire)
            {
                // Advance only application authority; the WebSocket and cookie
                // remain real. Do not shorten or sleep through the policy.
                clock.Advance(TimeSpan.FromHours(1));
            }
            else
            {
                // Fixture-only persisted mutation; re-enabling must not make the
                // previously issued connection revision current again.
                await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                    UPDATE federated_identity_connections SET "Enabled"=false WHERE "Id"=@id;
                    UPDATE federated_identity_connections SET "Enabled"=true WHERE "Id"=@id;
                    """, ("id", graph.ConnectionId));
            }

            if (monitor)
            {
                // No client invocation, dispatch, fixture Abort, or cancelled
                // receive may trigger the termination under observation.
                using var closeDeadline = CancellationTokenSource.CreateLinkedTokenSource(deadline.Token);
                closeDeadline.CancelAfter(TimeSpan.FromSeconds(25));
                var idleWire = new LiveSignalRWire(socket, closeDeadline.Token);
                await idleWire.AssertServerClosedWithoutDeliveryAsync();
                while (authorityMonitor.TrackedCount != 0 ||
                       registry.GetForTarget(graph.Tenant.Id, RealtimeSubscriptionType.User, identity.UserId)
                           .Any(item => item.ConnectionId == subscription.ConnectionId))
                    await Task.Delay(50, closeDeadline.Token);

                var blocked = await QueueLiveEventAsync(database, graph, identity.UserId);
                Assert.Equal("NoAuthorizedRecipient",
                    (await AwaitLiveDispatchAsync(database, blocked, deadline.Token)).LastErrorCode);
                using var rejected = await browser.GetAsync("/api/auth/host-test", deadline.Token);
                Assert.Equal(HttpStatusCode.Unauthorized, rejected.StatusCode);
                Console.WriteLine(expire
                    ? "OIDC_IDLE_MONITOR expiry AUTONOMOUS_CLOSE"
                    : "OIDC_IDLE_MONITOR revision AUTONOMOUS_CLOSE");
                return;
            }

            // NoAuthorizedRecipient is checked on a completed real dispatch,
            // not inferred from a silence timeout or from an empty queue.
            Assert.Contains(registry.GetForTarget(graph.Tenant.Id, RealtimeSubscriptionType.User, identity.UserId),
                item => item.ConnectionId == subscription.ConnectionId);
            var denied = await QueueLiveEventAsync(database, graph, identity.UserId);
            Assert.Equal("NoAuthorizedRecipient",
                (await AwaitLiveDispatchAsync(database, denied, deadline.Token)).LastErrorCode);

            // Retain one pending reader across the observation and subsequent
            // invocation. Cancelling a pending receive would itself terminate
            // the client socket and invalidate the baseline.
            Task? idleObservation = null;
            if (observeIdle)
            {
                idleObservation = wire.AssertServerClosedWithoutDeliveryAsync();
                var completed = await Task.WhenAny(idleObservation,
                    Task.Delay(TimeSpan.FromSeconds(5), deadline.Token));
                if (completed == idleObservation)
                {
                    await idleObservation;
                    Assert.Fail("Baseline changed: the transport closed without a subsequent invocation.");
                }
                Assert.False(idleObservation.IsCompleted);
                Assert.Equal(WebSocketState.Open, socket.State);
                Assert.Contains(registry.GetForTarget(graph.Tenant.Id, RealtimeSubscriptionType.User, identity.UserId),
                    item => item.ConnectionId == subscription.ConnectionId);
                Console.WriteLine(expire
                    ? "OIDC_IDLE_BASELINE expiry OPEN_AFTER_5S"
                    : "OIDC_IDLE_BASELINE revision OPEN_AFTER_5S");
            }

            // Existing policy checks the next invocation and aborts the socket.
            // The baseline does not claim an unbounded idle lifetime.
            await wire.SendAsync("""{"type":1,"invocationId":"invalid","target":"SubscribeUser","arguments":[]}""");
            await (idleObservation ?? wire.AssertServerClosedWithoutDeliveryAsync());
            while (registry.GetForTarget(graph.Tenant.Id, RealtimeSubscriptionType.User, identity.UserId)
                       .Any(item => item.ConnectionId == subscription.ConnectionId))
                await Task.Delay(50, deadline.Token);

            using var stale = await browser.GetAsync("/api/auth/host-test", deadline.Token);
            Assert.Equal(HttpStatusCode.Unauthorized, stale.StatusCode);
        });

    private static void ConfigureLiveRealtimeFixture(IServiceCollection services, bool monitorEnabled, bool dispatchEnabled)
    {
        services.AddSignalR();
        services.Configure<RealtimeOptions>(options =>
        {
            options.DispatcherPollSeconds = 1;
            options.EnableFederatedSessionMonitor = monitorEnabled;
        });
        services.AddSingleton<FederatedRealtimeSessionMonitor>();
        services.AddHostedService(sp => sp.GetRequiredService<FederatedRealtimeSessionMonitor>());
        services.AddSingleton<HubSubscriptionRegistry>();
        services.AddSingleton<RealtimeDiagnostics>();
        services.AddScoped<IFeatureFlagService, LiveRealtimeFeatures>();
        services.AddScoped<IHubSubscriptionAuthorizer>(sp =>
        {
            var resources = new RecordingSubscriptionResources();
            return new HubSubscriptionAuthorizer(sp.GetRequiredService<IUserSessionService>(),
                sp.GetRequiredService<ICurrentTenant>(), sp.GetRequiredService<IFeatureFlagService>(),
                resources, resources, resources);
        });
        services.AddScoped<IRealtimeDispatchAuthorizer>(sp =>
            RealtimeDispatchDeliveryTests.CreateWithPersistedSessions(sp.GetRequiredService<IUserSessionService>()));
        services.AddScoped<IOutboxEventRepository, OutboxEventRepository>();
        if (dispatchEnabled) services.AddHostedService<OutboxDispatcher>();
    }

    private static async Task<Guid> QueueLiveEventAsync(string database, Graph graph, Guid userId)
    {
        await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
        var tenant = new CurrentTenantService();
        tenant.SetTenant(graph.Tenant.Id, graph.Tenant.Slug);
        var outbox = new TransactionalOutbox(new OutboxEventRepository(db), tenant, new HostClock());
        var id = Guid.NewGuid();
        var envelope = new DurableEventEnvelope(id, "Notifications.NotificationReadStateChanged.v1", 1,
            DateTimeOffset.UtcNow, graph.Tenant.Id, "Synthetic", Guid.NewGuid(), 1,
            RealtimeActor.System(), "live-realtime-fixture", null,
            JsonSerializer.SerializeToElement(new { unreadCount = 1 }));
        var queued = await outbox.EnqueueAsync(envelope, [new(RealtimeSubscriptionType.User, userId)]);
        Assert.True(queued.IsSuccess, queued.Error);
        await db.SaveChangesAsync();
        return id;
    }

    private static async Task<Coglatas.Domain.Entities.OutboxEvent> AwaitLiveDispatchAsync(
        string database, Guid id, CancellationToken cancellationToken)
    {
        while (true)
        {
            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var row = await db.OutboxEvents.AsNoTracking().SingleAsync(item => item.Id == id, cancellationToken);
            if (row.Status == OutboxEventStatus.Delivered)
                return row;
            Assert.True(row.Status is OutboxEventStatus.Pending or OutboxEventStatus.Processing,
                "Live outbox event failed or was not dispatched.");
            await Task.Delay(50, cancellationToken);
        }
    }

    private sealed class LiveRealtimeClock : IClock
    {
        private long _offsetTicks;
        public bool MonitorEnabled { get; init; }
        public bool DispatchEnabled { get; init; } = true;
        public DateTimeOffset UtcNow => DateTimeOffset.UtcNow.AddTicks(Interlocked.Read(ref _offsetTicks));
        public void Advance(TimeSpan interval) => Interlocked.Add(ref _offsetTicks, interval.Ticks);
    }

    private sealed class LiveRealtimeFeatures : IFeatureFlagService
    {
        public Task<bool> IsEnabledAsync(string key, CancellationToken cancellationToken = default) =>
            Task.FromResult(key is FeatureKeys.RealtimeSignalR or FeatureKeys.AuthorizedRealtimeGroups or FeatureKeys.TransactionalOutbox);

        public Task<Result> RequireEnabledAsync(string key, CancellationToken cancellationToken = default) =>
            throw new InvalidOperationException("Unexpected fixture feature mutation guard.");

        public Task<IReadOnlyList<string>> GetEnabledFeaturesAsync(Guid tenantId, CancellationToken cancellationToken = default) =>
            throw new InvalidOperationException("Unexpected fixture feature enumeration.");
    }

    // Minimal JSON SignalR protocol reader over an actual TLS WebSocket. No
    // network destinations, credentials or payloads are supplied by callers.
    private sealed class LiveSignalRWire(ClientWebSocket socket, CancellationToken cancellationToken)
    {
        private readonly Queue<string> _frames = new();
        private readonly byte[] _buffer = new byte[4096];

        public async Task SendAsync(string json) =>
            await socket.SendAsync(Encoding.UTF8.GetBytes(json + '\u001e').AsMemory(),
                WebSocketMessageType.Text, true, cancellationToken);

        public async Task<JsonDocument?> ReadAsync()
        {
            while (_frames.Count == 0)
            {
                using var message = new MemoryStream();
                ValueWebSocketReceiveResult frame;
                do
                {
                    frame = await socket.ReceiveAsync(_buffer.AsMemory(), cancellationToken);
                    if (frame.MessageType == WebSocketMessageType.Close)
                        return null;
                    Assert.Equal(WebSocketMessageType.Text, frame.MessageType);
                    message.Write(_buffer, 0, frame.Count);
                    Assert.True(message.Length <= 65536);
                } while (!frame.EndOfMessage);

                var text = Encoding.UTF8.GetString(message.ToArray());
                Assert.EndsWith("\u001e", text, StringComparison.Ordinal);
                foreach (var record in text.Split('\u001e', StringSplitOptions.RemoveEmptyEntries))
                    _frames.Enqueue(record);
            }
            return JsonDocument.Parse(_frames.Dequeue());
        }

        public async Task AssertSubscribedAsync(string invocation)
        {
            while (true)
            {
                using var frame = await ReadAsync();
                Assert.NotNull(frame);
                var root = frame.RootElement;
                var type = root.GetProperty("type").GetInt32();
                if (type == 6) continue; // ping
                Assert.Equal(3, type);
                Assert.Equal(invocation, root.GetProperty("invocationId").GetString());
                Assert.True(root.GetProperty("result").GetProperty("allowed").GetBoolean());
                return;
            }
        }

        public async Task AssertDeliveredAsync(Guid eventId)
        {
            while (true)
            {
                using var frame = await ReadAsync();
                Assert.NotNull(frame);
                var root = frame.RootElement;
                var type = root.GetProperty("type").GetInt32();
                if (type == 6) continue;
                Assert.Equal(1, type);
                Assert.Equal("DurableEvent", root.GetProperty("target").GetString());
                Assert.Equal(eventId, root.GetProperty("arguments")[0].GetProperty("eventId").GetGuid());
                return;
            }
        }

        public async Task AssertServerClosedWithoutDeliveryAsync()
        {
            try
            {
                while (true)
                {
                    using var frame = await ReadAsync();
                    if (frame is null) return; // Actual WebSocket close frame.
                    var root = frame.RootElement;
                    var type = root.GetProperty("type").GetInt32();
                    if (type is 6 or 7) continue; // Ping or SignalR close; await transport close.
                    Assert.Equal(3, type);
                    Assert.Equal("invalid", root.GetProperty("invocationId").GetString());
                    if (root.TryGetProperty("result", out var result))
                        Assert.False(result.GetProperty("allowed").GetBoolean());
                    else
                        Assert.True(root.TryGetProperty("error", out _));
                }
            }
            catch (WebSocketException exception) when (
                exception.WebSocketErrorCode == WebSocketError.ConnectionClosedPrematurely &&
                !cancellationToken.IsCancellationRequested)
            {
                // A server-side abort can terminate the transport without a
                // graceful WebSocket close frame. A client timeout is not a pass.
            }
        }
    }
}
