using System.Collections.Concurrent;
using Coglatas.Application.Auth;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Common.Tenancy;
using Coglatas.Domain.Enums;
using Coglatas.Web.Realtime;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;

namespace Coglatas.Tests.Realtime;

public sealed class FederatedRealtimeSessionMonitorTests
{
    [Fact]
    public async Task DisabledMonitorDoesNotReadOrTrackAuthority()
    {
        await using var fixture = new Fixture(enabled: false);
        Assert.True(await fixture.TrackAsync("disabled", () => Assert.Fail("Unexpected abort")));
        await fixture.Monitor.SweepAsync(default);
        Assert.Equal(0, fixture.Reader.Reads);
        Assert.Equal(0, fixture.Monitor.TrackedCount);
    }

    [Fact]
    public async Task ValidLocalSessionIsNotPeriodicallyMonitored()
    {
        await using var fixture = new Fixture();
        fixture.Reader.Observation = fixture.Valid with { IsFederated = false };
        Assert.True(await fixture.TrackAsync("local", () => Assert.Fail("Local session was aborted")));
        fixture.Time.Advance(TimeSpan.FromMinutes(2));
        fixture.Clock.UtcNow = fixture.Clock.UtcNow.AddHours(9);
        await fixture.Monitor.SweepAsync(default);
        Assert.Equal(1, fixture.Reader.Reads);
        Assert.Equal(0, fixture.Monitor.TrackedCount);
    }

    [Fact]
    public async Task ExpiryClosesWithoutAdditionalReadAndDoesNotRepeatAbort()
    {
        await using var fixture = new Fixture();
        var closes = 0;
        Assert.True(await fixture.TrackAsync("expiry", () => closes++));
        fixture.Clock.UtcNow = fixture.Valid.ExpiresAt!.Value;
        await fixture.Monitor.SweepAsync(default);
        await fixture.Monitor.SweepAsync(default);
        Assert.Equal(1, closes);
        Assert.Equal(1, fixture.Reader.Reads);
        Assert.Equal(0, fixture.Monitor.TrackedCount);
    }

    [Fact]
    public async Task RevisionInvalidationIsObservedAndClosesTheCurrentConnection()
    {
        await using var fixture = new Fixture();
        var closes = 0;
        Assert.True(await fixture.TrackAsync("revision", () => closes++));
        fixture.Reader.Observation = new(SessionValidationResult.Failure("FederatedSessionAuthorityChanged"));
        fixture.Time.Advance(TimeSpan.FromSeconds(10));
        await fixture.Monitor.SweepAsync(default);
        Assert.Equal(2, fixture.Reader.Reads);
        Assert.Equal(1, closes);
        Assert.Equal(0, fixture.Monitor.TrackedCount);
        Assert.All(fixture.Reader.TenantIds, tenantId => Assert.Equal(fixture.Identity.TenantId, tenantId));
    }

    [Fact]
    public async Task ObservationLeaseExpiresEvenWhenApplicationClockDoesNotAdvance()
    {
        await using var fixture = new Fixture();
        var closes = 0;
        Assert.True(await fixture.TrackAsync("lease", () => closes++));
        fixture.Time.Advance(TimeSpan.FromSeconds(60));
        await fixture.Monitor.SweepAsync(default);
        Assert.Equal(1, closes);
        Assert.Equal(1, fixture.Reader.Reads);
        Assert.Equal(0, fixture.Monitor.TrackedCount);
    }

    [Fact]
    public async Task CapacityAndDisconnectCleanupAreBounded()
    {
        await using var fixture = new Fixture();
        for (var index = 0; index < FederatedRealtimeSessionMonitor.Capacity; index++)
            Assert.True(await fixture.TrackAsync("connection-" + index, () => Assert.Fail("Unexpected abort")));

        Assert.False(await fixture.TrackAsync("overflow", () => Assert.Fail("Untracked connection was aborted")));
        Assert.Equal(FederatedRealtimeSessionMonitor.Capacity, fixture.Monitor.TrackedCount);
        fixture.Monitor.Untrack("connection-0");
        Assert.True(await fixture.TrackAsync("replacement", () => Assert.Fail("Unexpected abort")));
        Assert.Equal(FederatedRealtimeSessionMonitor.Capacity, fixture.Monitor.TrackedCount);

        fixture.Reader.Observation = fixture.Valid with { IsFederated = false };
        Assert.True(await fixture.TrackAsync("local", () => Assert.Fail("Local session was aborted")));
        Assert.Equal(FederatedRealtimeSessionMonitor.Capacity, fixture.Monitor.TrackedCount);
    }

    [Fact]
    public async Task SweepUsesBoundedOldestFirstBatchesAndFreshScopes()
    {
        await using var fixture = new Fixture();
        var count = FederatedRealtimeSessionMonitor.BatchSize + 3;
        for (var index = 0; index < count; index++)
        {
            Assert.True(await fixture.TrackAsync("connection-" + index, () => Assert.Fail("Unexpected abort")));
            fixture.Time.Advance(TimeSpan.FromMilliseconds(1));
        }
        fixture.Time.Advance(TimeSpan.FromSeconds(10));

        fixture.Reader.Delay = TimeSpan.FromMilliseconds(25);
        await fixture.Monitor.SweepAsync(default);
        Assert.Equal(count + FederatedRealtimeSessionMonitor.BatchSize, fixture.Reader.Reads);
        Assert.InRange(fixture.Reader.PeakConcurrent, 1, FederatedRealtimeSessionMonitor.MaximumConcurrentReads);
        await fixture.Monitor.SweepAsync(default);
        Assert.Equal(count * 2, fixture.Reader.Reads);
        Assert.Equal(count, fixture.Monitor.TrackedCount);
        Assert.Equal(count * 2, fixture.Reader.Scopes.Distinct().Count());
    }

    [Fact]
    public async Task UnknownAuthorityFailsClosedWithoutChangingTheUnderlyingSession()
    {
        await using var fixture = new Fixture();
        var closes = 0;
        Assert.True(await fixture.TrackAsync("unavailable", () => closes++));
        fixture.Reader.Fail = true;
        Assert.False(await fixture.TrackAsync("rejected", () => Assert.Fail("Unexpected abort")));
        fixture.Time.Advance(TimeSpan.FromSeconds(10));
        await fixture.Monitor.SweepAsync(default);
        Assert.Equal(1, closes);
        Assert.Equal(0, fixture.Monitor.TrackedCount);
    }

    [Fact]
    public async Task FailedExpiryAbortRemainsTrackedAndRetriesOnlyAtBoundedInterval()
    {
        await using var fixture = new Fixture();
        var attempts = 0;
        Assert.True(await fixture.TrackAsync("retry", () =>
        {
            if (++attempts == 1)
                throw new InvalidOperationException("Synthetic abort failure");
        }));
        fixture.Clock.UtcNow = fixture.Valid.ExpiresAt!.Value;

        await fixture.Monitor.SweepAsync(default);
        Assert.Equal(1, attempts);
        Assert.Equal(1, fixture.Monitor.TrackedCount);
        fixture.Time.Advance(TimeSpan.FromSeconds(4));
        await fixture.Monitor.SweepAsync(default);
        Assert.Equal(1, attempts);

        fixture.Time.Advance(TimeSpan.FromSeconds(1));
        await fixture.Monitor.SweepAsync(default);
        Assert.Equal(2, attempts);
        Assert.Equal(0, fixture.Monitor.TrackedCount);
        Assert.Equal(1, fixture.Reader.Reads);
        fixture.Time.Advance(TimeSpan.FromSeconds(10));
        await fixture.Monitor.SweepAsync(default);
        Assert.Equal(2, attempts);
    }

    [Fact]
    public async Task FailedInvalidAuthorityAbortNeverRenewsAndRemainsWithinCapacity()
    {
        await using var fixture = new Fixture();
        var attempts = 0;
        Assert.True(await fixture.TrackAsync("closing", () =>
        {
            attempts++;
            throw new InvalidOperationException("Synthetic persistent abort failure");
        }));
        fixture.Reader.Observation = new(SessionValidationResult.Failure("FederatedSessionAuthorityChanged"));
        fixture.Time.Advance(TimeSpan.FromSeconds(10));
        await fixture.Monitor.SweepAsync(default);
        Assert.Equal(1, attempts);
        Assert.Equal(2, fixture.Reader.Reads);
        Assert.Equal(1, fixture.Monitor.TrackedCount);

        // A later valid observation cannot renew a connection already closing.
        fixture.Reader.Observation = fixture.Valid;
        fixture.Time.Advance(TimeSpan.FromSeconds(10));
        await fixture.Monitor.SweepAsync(default);
        Assert.Equal(2, attempts);
        Assert.Equal(2, fixture.Reader.Reads);
        Assert.Equal(1, fixture.Monitor.TrackedCount);

        for (var index = 1; index < FederatedRealtimeSessionMonitor.Capacity; index++)
            Assert.True(await fixture.TrackAsync("healthy-" + index, () => Assert.Fail("Unexpected abort")));
        Assert.False(await fixture.TrackAsync("overflow", () => Assert.Fail("Unexpected abort")));
        Assert.Equal(FederatedRealtimeSessionMonitor.Capacity, fixture.Monitor.TrackedCount);
    }

    [Fact]
    public async Task DisconnectCleanupPreventsRetryAgainstReplacementConnection()
    {
        await using var fixture = new Fixture();
        var oldAttempts = 0;
        var replacementAttempts = 0;
        Assert.True(await fixture.TrackAsync("reused", () =>
        {
            oldAttempts++;
            throw new InvalidOperationException("Synthetic abort failure");
        }));
        fixture.Reader.Observation = new(SessionValidationResult.Failure("FederatedSessionAuthorityChanged"));
        fixture.Time.Advance(TimeSpan.FromSeconds(10));
        await fixture.Monitor.SweepAsync(default);
        Assert.Equal(1, oldAttempts);
        fixture.Monitor.Untrack("reused");

        fixture.Reader.Observation = fixture.Valid;
        Assert.True(await fixture.TrackAsync("reused", () => replacementAttempts++));
        fixture.Time.Advance(TimeSpan.FromSeconds(5));
        await fixture.Monitor.SweepAsync(default);
        Assert.Equal(1, oldAttempts);
        Assert.Equal(0, replacementAttempts);
        Assert.Equal(1, fixture.Monitor.TrackedCount);
    }

    [Fact]
    public async Task FullCapacitySweepCoversAllConnectionsAndDrainsInvalidation()
    {
        await using var fixture = new Fixture();
        var capacity = FederatedRealtimeSessionMonitor.Capacity;
        var batch = FederatedRealtimeSessionMonitor.BatchSize;
        var attempts = new ConcurrentDictionary<int, int>();
        for (var index = 0; index < capacity; index++)
        {
            var connection = index;
            Assert.True(await fixture.TrackAsync("full-" + connection,
                () => attempts.AddOrUpdate(connection, 1, (_, count) => count + 1)));
        }

        fixture.Reader.Delay = TimeSpan.FromMilliseconds(25);
        fixture.Time.Advance(TimeSpan.FromSeconds(10));
        for (var processed = 0; processed < capacity; processed += batch)
        {
            await fixture.Monitor.SweepAsync(default);
            Assert.Equal(capacity + Math.Min(capacity, processed + batch), fixture.Reader.Reads);
            Assert.Equal(capacity, fixture.Monitor.TrackedCount);
            Assert.Empty(attempts);
        }

        // Revisit the entire full-capacity registry after an authoritative
        // revision denial, not merely the first eligible batch.
        fixture.Reader.Observation = new(SessionValidationResult.Failure("FederatedSessionAuthorityChanged"));
        fixture.Time.Advance(TimeSpan.FromSeconds(10));
        for (var processed = 0; processed < capacity; processed += batch)
        {
            await fixture.Monitor.SweepAsync(default);
            Assert.Equal(capacity * 2 + Math.Min(capacity, processed + batch), fixture.Reader.Reads);
            Assert.Equal(Math.Max(0, capacity - processed - batch), fixture.Monitor.TrackedCount);
        }

        Assert.Equal(capacity, attempts.Count);
        Assert.All(attempts.Values, count => Assert.Equal(1, count));
        Assert.Equal(capacity * 3, fixture.Reader.Scopes.Distinct().Count());
        Assert.InRange(fixture.Reader.PeakConcurrent, 1, FederatedRealtimeSessionMonitor.MaximumConcurrentReads);
        await fixture.Monitor.SweepAsync(default);
        Assert.Equal(capacity * 3, fixture.Reader.Reads);
    }

    [Fact]
    public async Task ConcurrentAdmissionAndSweepShareTheSameReadLimit()
    {
        await using var fixture = new Fixture();
        var batch = FederatedRealtimeSessionMonitor.BatchSize;
        for (var index = 0; index < batch; index++)
            Assert.True(await fixture.TrackAsync("existing-" + index, () => Assert.Fail("Unexpected abort")));

        fixture.Time.Advance(TimeSpan.FromSeconds(10));
        fixture.Reader.Delay = TimeSpan.FromMilliseconds(25);
        var sweep = fixture.Monitor.SweepAsync(default);
        var admissions = Enumerable.Range(0, batch).Select(index =>
            fixture.TrackAsync("new-" + index, () => Assert.Fail("Unexpected abort"))).ToArray();
        Assert.All(await Task.WhenAll(admissions), admitted => Assert.True(admitted));
        await sweep;

        Assert.Equal(batch * 3, fixture.Reader.Reads);
        Assert.Equal(batch * 2, fixture.Monitor.TrackedCount);
        Assert.Equal(batch * 3, fixture.Reader.Scopes.Distinct().Count());
        Assert.InRange(fixture.Reader.PeakConcurrent, 1, FederatedRealtimeSessionMonitor.MaximumConcurrentReads);
    }

    private sealed class Fixture : IAsyncDisposable
    {
        private readonly ServiceProvider _services;
        public MutableClock Clock { get; } = new();
        public ManualTimestamp Time { get; } = new();
        public RecordingAuthority Reader { get; } = new();
        public HubAuthorizationContext Identity { get; } = new(Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid());
        public SessionAuthorityObservation Valid { get; }
        public FederatedRealtimeSessionMonitor Monitor { get; }

        public Fixture(bool enabled = true)
        {
            Valid = new(SessionValidationResult.Success(SystemRole.User), Clock.UtcNow.AddHours(1), true);
            Reader.Observation = Valid;
            _services = new ServiceCollection()
                .AddScoped<CurrentTenantService>()
                .AddScoped<ICurrentTenantAccessor>(sp => sp.GetRequiredService<CurrentTenantService>())
                .AddScoped<ICurrentTenant>(sp => sp.GetRequiredService<CurrentTenantService>())
                .AddScoped<IReadOnlySessionAuthority>(sp => new ScopedAuthority(Reader,
                    sp.GetRequiredService<ICurrentTenant>()))
                .BuildServiceProvider();
            Monitor = new FederatedRealtimeSessionMonitor(_services.GetRequiredService<IServiceScopeFactory>(),
                Clock, Options.Create(new RealtimeOptions { EnableFederatedSessionMonitor = enabled }),
                NullLogger<FederatedRealtimeSessionMonitor>.Instance, Time);
        }

        public Task<bool> TrackAsync(string id, Action abort) =>
            Monitor.TryTrackAsync(id, Identity, "fixture", abort, default);

        public async ValueTask DisposeAsync()
        {
            Monitor.Dispose();
            await _services.DisposeAsync();
        }
    }

    private sealed class MutableClock : IClock
    {
        public DateTimeOffset UtcNow { get; set; } = new(2026, 12, 9, 0, 0, 0, TimeSpan.Zero);
    }

    private sealed class ManualTimestamp : TimeProvider
    {
        private long _timestamp;
        public override long TimestampFrequency => 1000;
        public override long GetTimestamp() => Interlocked.Read(ref _timestamp);
        public void Advance(TimeSpan duration) => Interlocked.Add(ref _timestamp, (long)duration.TotalMilliseconds);
    }

    private sealed class RecordingAuthority
    {
        private int _reads;
        private int _active;
        private int _peak;
        public int Reads => Volatile.Read(ref _reads);
        public int PeakConcurrent => Volatile.Read(ref _peak);
        public bool Fail { get; set; }
        public TimeSpan Delay { get; set; }
        public SessionAuthorityObservation Observation { get; set; } = new(SessionValidationResult.Failure("Unconfigured"));
        public ConcurrentBag<Guid> TenantIds { get; } = new();
        public ConcurrentBag<Guid> Scopes { get; } = new();

        public async Task<SessionAuthorityObservation> ReadAsync(Guid tenantId, Guid scopeId, CancellationToken cancellationToken)
        {
            Interlocked.Increment(ref _reads);
            TenantIds.Add(tenantId);
            Scopes.Add(scopeId);
            var active = Interlocked.Increment(ref _active);
            int peak;
            do
            {
                peak = Volatile.Read(ref _peak);
                if (active <= peak) break;
            } while (Interlocked.CompareExchange(ref _peak, active, peak) != peak);
            try
            {
                if (Delay > TimeSpan.Zero) await Task.Delay(Delay, cancellationToken);
                if (Fail) throw new InvalidOperationException("Synthetic authority failure");
                return Observation;
            }
            finally
            {
                Interlocked.Decrement(ref _active);
            }
        }
    }

    private sealed class ScopedAuthority(RecordingAuthority reader, ICurrentTenant tenant) : IReadOnlySessionAuthority
    {
        private readonly Guid _scopeId = Guid.NewGuid();

        public Task<SessionAuthorityObservation> InspectAsync(Guid userId, Guid sessionId,
            Guid tenantId, CancellationToken cancellationToken = default)
        {
            if (!tenant.IsAvailable || tenant.TenantId != tenantId)
                return Task.FromResult(new SessionAuthorityObservation(
                    SessionValidationResult.Failure("UnexpectedTenantScope")));

            return reader.ReadAsync(tenant.TenantId, _scopeId, cancellationToken);
        }
    }
}
