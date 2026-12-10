using System.Collections.Concurrent;
using System.Diagnostics;
using System.Text.Json;
using Coglatas.Application.Auth;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Common.Tenancy;
using Coglatas.Infrastructure.Audit;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Web.Realtime;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;

namespace Coglatas.Tests.PostgreSql;

public sealed partial class FederatedIdentityPostgreSqlTests
{
    [PostgreSqlFact]
    public Task MonitorFullCapacityUsesPersistedAuthorityWithoutActivityWrites() =>
        WithDatabase(async database =>
        {
            var reportPath = Environment.GetEnvironmentVariable("COGLATAS_OIDC_CAPACITY_REPORT");
            Assert.False(string.IsNullOrWhiteSpace(reportPath));
            Assert.True(Path.IsPathFullyQualified(reportPath!));

            var graph = await SeedAsync(database);
            var capacity = FederatedRealtimeSessionMonitor.Capacity;
            var batch = FederatedRealtimeSessionMonitor.BatchSize;
            using var deadline = new CancellationTokenSource(TimeSpan.FromMinutes(3));

            // Actual canonical sign-in creates distinct persisted sessions for
            // one synthetic account, not fabricated authority responses.
            var identities = new List<HubAuthorizationContext>(capacity);
            for (var index = 0; index < capacity; index++)
            {
                await using var scope = CreateScope(database, graph.Tenant);
                var login = await scope.Service.SignInFederatedAsync(
                    Identity(graph), index == 0 ? Token : null, deadline.Token);
                Assert.True(login.IsSuccess, login.Error);
                var session = Assert.IsType<LoginResponse>(login.Value);
                identities.Add(new HubAuthorizationContext(session.UserId, session.SessionId, graph.Tenant.Id));
            }
            Assert.Single(identities.Select(identity => identity.UserId).Distinct());
            Assert.Equal(capacity, identities.Select(identity => identity.SessionId).Distinct().Count());
            var initialState = await CaptureAuthorityObservationStateAsync(database);
            Assert.Equal(capacity, initialState.Sessions.Length);

            // The observation clock is deliberately beyond LastSeenAt's
            // normal update threshold. The scheduling clock is controlled
            // independently so this measures work, not intentional delays.
            var clock = new FixedClock(Now.AddMinutes(30));
            var time = new CapacityTimestamp();
            var metrics = new PersistedReadMetrics();
            await using var services = new ServiceCollection()
                .AddScoped<CurrentTenantService>()
                .AddScoped<ICurrentTenant>(sp => sp.GetRequiredService<CurrentTenantService>())
                .AddScoped<ICurrentTenantAccessor>(sp => sp.GetRequiredService<CurrentTenantService>())
                .AddScoped<ICurrentUser>(_ => new AnonymousCurrentUser())
                .AddSingleton<IClock>(clock)
                .AddDbContext<AppDbContext>(options => options.UseNpgsql(database))
                .AddScoped<ISessionRepository, SessionRepository>()
                .AddScoped<ITenantRepository, TenantRepository>()
                .AddScoped<IFederatedIdentityRepository, FederatedIdentityRepository>()
                .AddScoped<IAuditLogger, DbAuditLogger>()
                .AddScoped<IUnitOfWork>(sp => new EfUnitOfWork(sp.GetRequiredService<AppDbContext>()))
                .AddScoped<UserSessionService>()
                .AddSingleton(metrics)
                .AddScoped<IReadOnlySessionAuthority>(sp => new MeasuredPersistedAuthority(
                    sp.GetRequiredService<UserSessionService>(), metrics))
                .BuildServiceProvider();

            using var monitor = new FederatedRealtimeSessionMonitor(
                services.GetRequiredService<IServiceScopeFactory>(), clock,
                Options.Create(new RealtimeOptions { EnableFederatedSessionMonitor = true }),
                NullLogger<FederatedRealtimeSessionMonitor>.Instance, time);
            var aborts = new ConcurrentDictionary<int, int>();

            var admission = Stopwatch.StartNew();
            for (var index = 0; index < capacity; index++)
            {
                var connection = index;
                Assert.True(await monitor.TryTrackAsync("capacity-" + connection, identities[connection],
                    graph.Tenant.Slug, () => aborts.AddOrUpdate(connection, 1, (_, count) => count + 1),
                    deadline.Token));
            }
            admission.Stop();
            Assert.Equal(capacity, monitor.TrackedCount);
            Assert.Equal(capacity, metrics.Valid);
            Assert.Equal(0, metrics.Invalid);

            time.Advance(TimeSpan.FromSeconds(10));
            var healthyBatches = new List<double>();
            for (var processed = 0; processed < capacity; processed += batch)
            {
                var timer = Stopwatch.StartNew();
                await monitor.SweepAsync(deadline.Token);
                healthyBatches.Add(timer.Elapsed.TotalMilliseconds);
                Assert.Equal(capacity + Math.Min(capacity, processed + batch), metrics.Valid);
                Assert.Equal(0, metrics.Invalid);
                Assert.Equal(capacity, monitor.TrackedCount);
                Assert.Empty(aborts);
            }
            AssertAuthorityObservationUnchanged(initialState, await CaptureAuthorityObservationStateAsync(database));

            await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                UPDATE federated_identity_connections SET "Enabled"=false WHERE "Id"=@id;
                UPDATE federated_identity_connections SET "Enabled"=true WHERE "Id"=@id;
                """, ("id", graph.ConnectionId));
            var afterRevision = await CaptureAuthorityObservationStateAsync(database);

            time.Advance(TimeSpan.FromSeconds(10));
            var invalidatedBatches = new List<double>();
            for (var processed = 0; processed < capacity; processed += batch)
            {
                var timer = Stopwatch.StartNew();
                await monitor.SweepAsync(deadline.Token);
                invalidatedBatches.Add(timer.Elapsed.TotalMilliseconds);
                Assert.Equal(Math.Min(capacity, processed + batch), metrics.Invalid);
                Assert.Equal(Math.Max(0, capacity - processed - batch), monitor.TrackedCount);
                Assert.Equal(capacity * 2, metrics.Valid);
            }

            Assert.Equal(capacity, aborts.Count);
            Assert.All(aborts.Values, count => Assert.Equal(1, count));
            Assert.Equal(capacity * 3, metrics.Observations);
            Assert.InRange(metrics.PeakConcurrent, 1, FederatedRealtimeSessionMonitor.MaximumConcurrentReads);
            AssertAuthorityObservationUnchanged(afterRevision, await CaptureAuthorityObservationStateAsync(database));

            // Aggregate-only evidence. No account IDs, session IDs, SQL text,
            // connection strings, raw exceptions or credentials are emitted.
            var report = new
            {
                schemaVersion = 1,
                scope = "synthetic-single-account-real-postgresql-monitor-no-sockets",
                connections = capacity,
                distinctSessions = identities.Select(identity => identity.SessionId).Distinct().Count(),
                batchSize = batch,
                validObservations = metrics.Valid,
                invalidObservations = metrics.Invalid,
                peakConcurrent = metrics.PeakConcurrent,
                terminationRequests = aborts.Count,
                trackedAfterInvalidation = monitor.TrackedCount,
                admissionMs = admission.Elapsed.TotalMilliseconds,
                healthyBatchMs = healthyBatches,
                invalidatedBatchMs = invalidatedBatches,
                authorityStateUnchanged = true
            };
            Directory.CreateDirectory(Path.GetDirectoryName(reportPath!)!);
            await File.WriteAllTextAsync(reportPath!, JsonSerializer.Serialize(report), deadline.Token);
        });

    private sealed class CapacityTimestamp : TimeProvider
    {
        private long _timestamp;
        public override long TimestampFrequency => 1000;
        public override long GetTimestamp() => Interlocked.Read(ref _timestamp);
        public void Advance(TimeSpan duration) => Interlocked.Add(ref _timestamp, (long)duration.TotalMilliseconds);
    }

    private sealed class PersistedReadMetrics
    {
        private int _active;
        private int _peak;
        private int _valid;
        private int _invalid;

        public int PeakConcurrent => Volatile.Read(ref _peak);
        public int Valid => Volatile.Read(ref _valid);
        public int Invalid => Volatile.Read(ref _invalid);
        public int Observations => Valid + Invalid;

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

    private sealed class MeasuredPersistedAuthority(
        UserSessionService sessions, PersistedReadMetrics metrics) : IReadOnlySessionAuthority
    {
        public async Task<SessionAuthorityObservation> InspectAsync(
            Guid userId, Guid sessionId, Guid tenantId, CancellationToken cancellationToken = default)
        {
            metrics.Enter();
            try
            {
                var observation = await sessions.InspectAsync(userId, sessionId, tenantId, cancellationToken);
                metrics.Record(observation.Validation.IsValid);
                return observation;
            }
            finally
            {
                metrics.Exit();
            }
        }
    }
}
