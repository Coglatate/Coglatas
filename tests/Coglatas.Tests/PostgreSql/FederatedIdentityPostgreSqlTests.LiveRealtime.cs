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
        public LiveCapacityMetrics? CapacityMetrics { get; init; }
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
