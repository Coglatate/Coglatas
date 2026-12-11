using Coglatas.Application.Common;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;

namespace Coglatas.Tests.Aq;

public sealed class FeedbackExportMaintenancePassTests
{
    [Fact]
    public async Task ValidatesAllArgumentsBeforeAnyMaintenanceAndObservesInOrder()
    {
        var probe = new Probe();
        var pass = CreatePass(probe);
        var tenant = Guid.NewGuid();
        var requester = Guid.NewGuid();
        var token = CancellationToken.None;
        var cursor = new FeedbackExportRetiredClaim(new FeedbackExportExecutionKey(tenant, requester,
            Guid.NewGuid()), Guid.NewGuid());

        await Assert.ThrowsAsync<ArgumentOutOfRangeException>(() => pass.RunAsync(tenant, requester, 0, 1, 1, null, token));
        await Assert.ThrowsAsync<ArgumentOutOfRangeException>(() => pass.RunAsync(tenant, requester, 1, 101, 1, null, token));
        await Assert.ThrowsAsync<ArgumentOutOfRangeException>(() => pass.RunAsync(tenant, requester, 1, 1, 0, null, token));
        await Assert.ThrowsAsync<ArgumentOutOfRangeException>(() => pass.RunAsync(tenant, requester, 1, 1, 101, null, token));
        await Assert.ThrowsAsync<ArgumentException>(() => pass.RunAsync(tenant, requester, 1, 1, 1,
            cursor with { Key = cursor.Key with { TenantId = Guid.NewGuid() } }, token));
        await Assert.ThrowsAsync<ArgumentException>(() => pass.RunAsync(tenant, requester, 1, 1, 1,
            cursor with { ClaimToken = Guid.Empty }, token));
        await Assert.ThrowsAsync<ArgumentException>(() => pass.RunAsync(tenant, requester, 1, 1, 1,
            default(FeedbackExportRetiredClaim), token));
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => pass.RunAsync(tenant, requester, 1, 1, 1,
            null, new CancellationToken(true)));
        Assert.Equal(default, await pass.RunAsync(Guid.Empty, requester, 1, 1, 1, null, token));
        Assert.Empty(probe.Calls);

        Assert.Equal(default, await pass.RunAsync(tenant, requester, 1, 1, 1, cursor, token));
        Assert.Equal(new[] { "reconcile", "cleanup-discovery", "health" }, probe.Calls.ToArray());
    }

    [Fact]
    public async Task InvalidReconciliationReceiptDoesNotStartCleanupOrHealth()
    {
        var probe = new Probe { Reconciled = new FeedbackExportReconciliationResult(1, 1, 1) };
        var pass = CreatePass(probe);
        await Assert.ThrowsAsync<InvalidOperationException>(() => pass.RunAsync(
            Guid.NewGuid(), Guid.NewGuid(), 1, 1, 1, null, CancellationToken.None));
        Assert.Equal("reconcile", Assert.Single(probe.Calls));
    }

    [Fact]
    public async Task RejectsInvalidHealthPartitionsInsteadOfAcknowledgingMaintenance()
    {
        var valid = new FeedbackExportQueueHealth(8, 1, 1, 1, 1, 1, 1, 1, 1);
        var invalid = new[]
        {
            valid with { TotalCount = -1 },
            valid with { TotalCount = 7 },
            valid with { TotalCount = 9 },
            valid with { QueuedEligibleCount = -1 },
            valid with { RecoveryEligibleCount = -1 },
            valid with { LiveBuildingCount = -1 },
            valid with { ReadyCount = -1 },
            valid with { ExpiryDueCount = -1 },
            valid with { AttemptsExhaustedCount = -1 },
            valid with { FutureTransitionCount = -1 },
            valid with { TerminalCount = -1 },
            new FeedbackExportQueueHealth(long.MaxValue, long.MaxValue, 1, 0, 0, 0, 0, 0, 0),
            new FeedbackExportQueueHealth(0, long.MaxValue, long.MaxValue, 2, 0, 0, 0, 0, 0)
        };

        foreach (var observation in invalid)
        {
            var probe = new Probe { Health = observation };
            var pass = CreatePass(probe);
            await Assert.ThrowsAsync<InvalidOperationException>(() => pass.RunAsync(
                Guid.NewGuid(), Guid.NewGuid(), 1, 1, 1, null, CancellationToken.None));
            Assert.Equal(new[] { "reconcile", "cleanup-discovery", "health" }, probe.Calls.ToArray());
        }
    }

    [Fact]
    public async Task ReturnsValidHealthPartitionsIncludingEmptyAndLongMaximumTotals()
    {
        var valid = new[]
        {
            default(FeedbackExportQueueHealth),
            new FeedbackExportQueueHealth(8, 1, 1, 1, 1, 1, 1, 1, 1),
            new FeedbackExportQueueHealth(long.MaxValue, long.MaxValue - 1, 1, 0, 0, 0, 0, 0, 0)
        };

        foreach (var observation in valid)
        {
            var probe = new Probe { Health = observation };
            var pass = CreatePass(probe);
            var receipt = await pass.RunAsync(Guid.NewGuid(), Guid.NewGuid(), 1, 1, 1, null, CancellationToken.None);
            Assert.Equal(observation, receipt.Health);
            Assert.Equal(new[] { "reconcile", "cleanup-discovery", "health" }, probe.Calls.ToArray());
        }
    }

    private static FeedbackExportMaintenancePass CreatePass(Probe probe) =>
        new(probe, new FeedbackExportCleanupSweep(probe, new FeedbackExportClaimCleanup(probe, probe)), probe);

    private sealed class Probe : IFeedbackExportWorkReconciliation, IFeedbackExportRetiredClaims,
        IFeedbackExportCleanupInventory, IFeedbackExportClaimStorage, IFeedbackExportQueueHealth
    {
        public List<string> Calls { get; } = [];
        public FeedbackExportReconciliationResult Reconciled { get; init; }
        public FeedbackExportQueueHealth Health { get; init; }

        public Task<FeedbackExportReconciliationResult> ReconcileAsync(Guid tenantId, Guid requesterId,
            int maximumAttempts, int limit, CancellationToken cancellationToken)
        {
            Calls.Add("reconcile");
            return Task.FromResult(Reconciled);
        }

        public Task<IReadOnlyList<FeedbackExportRetiredClaim>> ListAsync(Guid tenantId, Guid requesterId,
            FeedbackExportRetiredClaim? after, int limit, CancellationToken cancellationToken)
        {
            Calls.Add("cleanup-discovery");
            return Task.FromResult<IReadOnlyList<FeedbackExportRetiredClaim>>([]);
        }

        public Task<FeedbackExportQueueHealth> ReadAsync(Guid tenantId, Guid requesterId,
            int maximumAttempts, CancellationToken cancellationToken)
        {
            Calls.Add("health");
            return Task.FromResult(Health);
        }

        public Task<IReadOnlyList<SurveyFeedbackExportArtifactManifest>> ReadRetiredClaimAsync(
            FeedbackExportExecutionKey key, Guid claimToken, CancellationToken cancellationToken) =>
            throw new InvalidOperationException("An empty discovery page cannot request retirement proof.");

        public Task<Result> SealAndDeleteAsync(FeedbackExportExecutionKey key, Guid claimToken,
            IReadOnlyList<SurveyFeedbackExportArtifactManifest> artifacts, CancellationToken cancellationToken) =>
            throw new InvalidOperationException("An empty discovery page cannot access storage.");
    }
}
