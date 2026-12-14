using Coglatas.Application.Auth;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Domain.Enums;
using Microsoft.Extensions.Options;

namespace Coglatas.Web.Realtime;

/// <summary>
/// Opt-in, instance-local termination of idle federated connections.
/// Existing invocation and dispatch authorization remain mandatory.
/// </summary>
public sealed class FederatedRealtimeSessionMonitor(
    IServiceScopeFactory scopes,
    IClock clock,
    IOptions<RealtimeOptions> options,
    ILogger<FederatedRealtimeSessionMonitor> logger,
    TimeProvider? monotonicTime = null) : BackgroundService
{
    // Provisional pilot bounds, deliberately not unbounded tenant configuration.
    internal const int Capacity = 128;
    internal const int BatchSize = 16;
    internal const int MaximumConcurrentReads = 4;
    private static readonly TimeSpan Tick = TimeSpan.FromSeconds(1);
    private static readonly TimeSpan RefreshInterval = TimeSpan.FromSeconds(10);
    private static readonly TimeSpan ReadTimeout = TimeSpan.FromSeconds(2);
    private static readonly TimeSpan AbortRetryInterval = TimeSpan.FromSeconds(5);
    private static readonly TimeSpan MaximumObservationAge = TimeSpan.FromSeconds(60);

    private readonly TimeProvider _monotonicTime = monotonicTime ?? TimeProvider.System;
    private readonly Lock _sync = new();
    private readonly Dictionary<string, Entry> _connections = new(StringComparer.Ordinal);
    private readonly SemaphoreSlim _readSlots = new(MaximumConcurrentReads, MaximumConcurrentReads);

    public bool Enabled => options.Value.EnableFederatedSessionMonitor;

    internal int TrackedCount
    {
        get { lock (_sync) return _connections.Count; }
    }

    /// <summary>Only called after the normal Hub connection authorization.</summary>
    internal async Task<bool> TryTrackAsync(string connectionId, HubAuthorizationContext identity,
        string tenantSlug, Action abort, CancellationToken disconnected)
    {
        if (!Enabled) return true;

        var observedAt = _monotonicTime.GetTimestamp();
        var observation = await InspectAsync(identity, tenantSlug, disconnected);
        if (observation is null || !observation.Validation.IsValid || disconnected.IsCancellationRequested)
            return false;
        // The existing password session lifecycle is not periodically monitored.
        if (!observation.IsFederated) return true;
        if (observation.ExpiresAt is not { } expiresAt || expiresAt <= clock.UtcNow)
            return false;

        lock (_sync)
        {
            if (_connections.Count >= Capacity || disconnected.IsCancellationRequested)
                return false;

            return _connections.TryAdd(connectionId, new Entry(connectionId, identity, tenantSlug,
                expiresAt, observation.Validation.CurrentSystemRole, abort, disconnected, observedAt));
        }
    }

    internal void Untrack(string connectionId)
    {
        lock (_sync) _connections.Remove(connectionId);
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (!Enabled) return;
        while (!stoppingToken.IsCancellationRequested)
        {
            await SweepAsync(stoppingToken);
            await Task.Delay(Tick, stoppingToken);
        }
    }

    // Snapshot work under the registry lock; never hold it over I/O or Abort.
    // The bounded oldest-first batch prevents a busy connection from repeatedly
    // taking another connection's observation slot. No per-connection timer.
    internal async Task SweepAsync(CancellationToken stoppingToken)
    {
        if (!Enabled) return;
        var now = clock.UtcNow;
        var timestamp = _monotonicTime.GetTimestamp();
        List<Entry> closing = [];
        Entry[] due;
        lock (_sync)
        {
            foreach (var entry in _connections.Values.ToArray())
            {
                if (entry.Disconnected.IsCancellationRequested)
                {
                    _connections.Remove(entry.ConnectionId);
                    continue;
                }

                if (entry.Closing)
                {
                    if (_monotonicTime.GetElapsedTime(entry.LastAbortAttempt, timestamp) >= AbortRetryInterval)
                    {
                        entry.LastAbortAttempt = timestamp;
                        closing.Add(entry);
                    }
                    continue;
                }

                if (entry.ExpiresAt <= now ||
                    _monotonicTime.GetElapsedTime(entry.ObservedAt, timestamp) >= MaximumObservationAge)
                {
                    entry.Closing = true;
                    entry.LastAbortAttempt = timestamp;
                    closing.Add(entry);
                }
            }

            due = _connections.Values
                .Where(entry => !entry.Closing &&
                    _monotonicTime.GetElapsedTime(entry.ObservedAt, timestamp) >= RefreshInterval)
                .OrderBy(entry => entry.ObservedAt)
                .Take(BatchSize)
                .ToArray();
        }

        foreach (var entry in closing) AttemptAbort(entry);

        await Parallel.ForEachAsync(due, new ParallelOptions
        {
            CancellationToken = stoppingToken,
            MaxDegreeOfParallelism = MaximumConcurrentReads
        }, async (entry, token) =>
        {
            if (entry.Disconnected.IsCancellationRequested) return;
            var observedAt = _monotonicTime.GetTimestamp();
            var observation = await InspectAsync(entry.Identity, entry.TenantSlug, token);
            if (observation is null || !observation.Validation.IsValid || !observation.IsFederated ||
                observation.ExpiresAt != entry.ExpiresAt ||
                observation.Validation.CurrentSystemRole != entry.SystemRole ||
                entry.ExpiresAt <= clock.UtcNow)
            {
                CloseIfCurrent(entry);
                return;
            }

            lock (_sync)
            {
                if (_connections.TryGetValue(entry.ConnectionId, out var current) &&
                    ReferenceEquals(entry, current) && !entry.Closing)
                    entry.ObservedAt = observedAt;
            }
        });
    }

    private async Task<SessionAuthorityObservation?> InspectAsync(HubAuthorizationContext identity,
        string tenantSlug, CancellationToken cancellationToken)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        deadline.CancelAfter(ReadTimeout);
        try
        {
            await _readSlots.WaitAsync(deadline.Token);
            try
            {
                await using var scope = scopes.CreateAsyncScope();
                scope.ServiceProvider.GetRequiredService<ICurrentTenantAccessor>()
                    .SetTenant(identity.TenantId, tenantSlug);
                var authority = scope.ServiceProvider.GetRequiredService<IReadOnlySessionAuthority>();
                return await authority.InspectAsync(identity.UserId, identity.SessionId,
                    identity.TenantId, deadline.Token);
            }
            finally
            {
                _readSlots.Release();
            }
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception) when (!cancellationToken.IsCancellationRequested)
        {
            // Unknown authority is not a renewable observation. Do not log raw
            // data-access exceptions, cookie values, identities or connection IDs.
            logger.LogWarning("Realtime session authority observation unavailable.");
            return null;
        }
    }

    private void CloseIfCurrent(Entry entry)
    {
        lock (_sync)
        {
            if (!_connections.TryGetValue(entry.ConnectionId, out var current) ||
                !ReferenceEquals(entry, current) || entry.Closing)
                return;
            entry.Closing = true;
            entry.LastAbortAttempt = _monotonicTime.GetTimestamp();
        }
        AttemptAbort(entry);
    }

    private void AttemptAbort(Entry entry)
    {
        // A failed transport abort must not discard the connection or renew
        // its authority. Keep it in the existing bounded registry and retry
        // on the monotonic interval until the request succeeds or disconnects.
        lock (_sync)
        {
            if (!_connections.TryGetValue(entry.ConnectionId, out var current) ||
                !ReferenceEquals(entry, current))
                return;
        }

        try
        {
            if (!entry.Disconnected.IsCancellationRequested)
            {
                entry.Abort();
                logger.LogInformation("Federated realtime transport termination requested by session authority monitor.");
            }

            lock (_sync)
            {
                if (_connections.TryGetValue(entry.ConnectionId, out var current) &&
                    ReferenceEquals(entry, current))
                    _connections.Remove(entry.ConnectionId);
            }
        }
        catch (Exception)
        {
            logger.LogWarning("Federated realtime transport termination request failed; bounded retry pending.");
        }
    }

    private sealed class Entry(
        string connectionId, HubAuthorizationContext identity, string tenantSlug,
        DateTimeOffset expiresAt, SystemRole? systemRole,
        Action abort, CancellationToken disconnected, long observedAt)
    {
        public string ConnectionId { get; } = connectionId;
        public HubAuthorizationContext Identity { get; } = identity;
        public string TenantSlug { get; } = tenantSlug;
        public DateTimeOffset ExpiresAt { get; } = expiresAt;
        public SystemRole? SystemRole { get; } = systemRole;
        public Action Abort { get; } = abort;
        public CancellationToken Disconnected { get; } = disconnected;
        public long ObservedAt { get; set; } = observedAt;
        public bool Closing { get; set; }
        public long LastAbortAttempt { get; set; }
    }
}
