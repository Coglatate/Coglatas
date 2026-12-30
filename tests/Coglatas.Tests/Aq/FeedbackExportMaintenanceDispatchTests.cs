using Coglatas.Application.SurveyFeedback.Csv;

namespace Coglatas.Tests.Aq;

public sealed class FeedbackExportMaintenanceDispatchTests
{
    private static readonly Guid Tenant = Guid.NewGuid();
    private static readonly FeedbackExportMaintenanceScopePosition First =
        new(Tenant, new Guid("10000000-0000-0000-0000-000000000001"), 2);
    private static readonly FeedbackExportMaintenanceScopePosition Second =
        new(Tenant, new Guid("20000000-0000-0000-0000-000000000001"), 2);
    private static readonly FeedbackExportRetiredClaim FirstClaim = new(
        new FeedbackExportExecutionKey(Tenant, First.RequesterId, Guid.NewGuid()), Guid.NewGuid());
    private static readonly CancellationToken Token = CancellationToken.None;

    [Fact]
    public async Task ResumesPartialCleanupBeforeLaterScopesAndReopensAuthority()
    {
        var discovery = new Discovery { Positions = [First, Second] };
        var factory = new Factory
        {
            Execute = (position, after) =>
            {
                if (position == First && after is null)
                    return new(default, new(1, 0, 1, FirstClaim), default);
                FeedbackExportRetiredClaim? expected = position == First ? FirstClaim : null;
                Assert.Equal(expected, after);
                return default;
            }
        };
        var dispatch = new FeedbackExportMaintenanceDispatch(discovery, factory);

        var initial = await dispatch.RunPageAsync(Tenant, 2, 2, 1, 1, null, Token);
        var observed = Assert.Single(initial.Observations);
        Assert.Equal(First, observed.Scope);
        Assert.Equal(1, observed.Receipt!.Value.Cleanup.FailedCount);
        Assert.Equal(new FeedbackExportMaintenanceDispatchPosition(First, FirstClaim), initial.Continuation);
        Assert.Equal(First, Assert.Single(factory.Disposed));

        var resumed = await dispatch.RunPageAsync(Tenant, 2, 2, 1, 1, initial.Continuation, Token);
        Assert.Equal(new[] { First, Second }, resumed.Observations.Select(item => item.Scope).ToArray());
        Assert.Equal(new FeedbackExportMaintenanceDispatchPosition(Second, null), resumed.Continuation);
        Assert.Equal(new[] { First, First, Second }, factory.Opened.ToArray());
        Assert.Equal(factory.Opened.ToArray(), factory.Disposed.ToArray());
        Assert.Equal(0, factory.Active);

        var end = await dispatch.RunPageAsync(Tenant, 2, 2, 1, 1, resumed.Continuation, Token);
        Assert.Empty(end.Observations);
        Assert.Null(end.Continuation);
    }

    [Fact]
    public async Task DeniedResumedScopeIsNotAReceiptAndDoesNotPreventLaterMaintenance()
    {
        var discovery = new Discovery { Positions = [First, Second] };
        var factory = new Factory { Denied = position => position == First };
        var dispatch = new FeedbackExportMaintenanceDispatch(discovery, factory);
        var result = await dispatch.RunPageAsync(Tenant, 2, 2, 1, 1,
            new FeedbackExportMaintenanceDispatchPosition(First, FirstClaim), Token);

        Assert.Collection(result.Observations,
            denied =>
            {
                Assert.Equal(First, denied.Scope);
                Assert.Null(denied.Receipt);
            },
            allowed =>
            {
                Assert.Equal(Second, allowed.Scope);
                Assert.NotNull(allowed.Receipt);
            });
        Assert.Equal(new[] { First, Second }, factory.Requested.ToArray());
        Assert.Equal(Second, Assert.Single(factory.Opened));
        Assert.Equal(Second, Assert.Single(factory.Disposed));
    }

    [Fact]
    public async Task ValidatesAllDiscoveredScopesAndContinuationBeforeOpeningAnyScope()
    {
        var discovery = new Discovery { IgnorePaging = true };
        var factory = new Factory();
        var dispatch = new FeedbackExportMaintenanceDispatch(discovery, factory);
        foreach (var malformed in new[]
        {
            new[] { First, Second with { TenantId = Guid.NewGuid() } },
            new[] { First, Second with { MaximumAttempts = 3 } },
            new[] { First, First },
            new[] { Second, First },
            new[] { First, default(FeedbackExportMaintenanceScopePosition) }
        })
        {
            discovery.Positions = malformed;
            await Assert.ThrowsAsync<InvalidOperationException>(() =>
                dispatch.RunPageAsync(Tenant, 2, 2, 1, 1, null, Token));
        }

        discovery.Positions = [First, Second];
        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            dispatch.RunPageAsync(Tenant, 2, 1, 1, 1, null, Token));
        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            dispatch.RunPageAsync(Tenant, 2, 3, 1, 1, new(First, FirstClaim), Token));
        await Assert.ThrowsAsync<ArgumentException>(() =>
            dispatch.RunPageAsync(Tenant, 2, 2, 1, 1, new(Second, FirstClaim), Token));
        await Assert.ThrowsAsync<ArgumentException>(() =>
            dispatch.RunPageAsync(Tenant, 3, 2, 1, 1, new(First, null), Token));
        await Assert.ThrowsAsync<ArgumentOutOfRangeException>(() =>
            dispatch.RunPageAsync(Tenant, 2, 2, 0, 1, null, Token));
        Assert.Empty(factory.Requested);
    }

    [Fact]
    public async Task OneScopeBudgetResumesWithoutDiscoveryAndRejectsNonAdvancingCleanup()
    {
        var discovery = new Discovery { Positions = [First, Second] };
        var factory = new Factory { Execute = (_, _) => new(default, new(1, 1, 0, FirstClaim), default) };
        var dispatch = new FeedbackExportMaintenanceDispatch(discovery, factory);
        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            dispatch.RunPageAsync(Tenant, 2, 1, 1, 1, new(First, FirstClaim), Token));

        Assert.Equal(0, discovery.Calls);
        Assert.Equal(First, Assert.Single(factory.Opened));
        Assert.Equal(First, Assert.Single(factory.Disposed));
    }

    [Fact]
    public async Task CancellationAndUnknownFailureDisposeCurrentScopeWithoutVisitingLaterScopes()
    {
        var discovery = new Discovery { Positions = [First, Second] };
        using var cancellation = new CancellationTokenSource();
        var factory = new Factory { CancelOnExecution = cancellation };
        var dispatch = new FeedbackExportMaintenanceDispatch(discovery, factory);
        var cancelledToken = cancellation.Token;
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
            dispatch.RunPageAsync(Tenant, 2, 2, 1, 1, null, cancelledToken));
        Assert.Equal(First, Assert.Single(factory.Disposed));
        Assert.Equal(First, Assert.Single(factory.Requested));

        var failed = new Factory { Execute = (_, _) => throw new IOException("Synthetic unknown outcome.") };
        dispatch = new FeedbackExportMaintenanceDispatch(discovery, failed);
        await Assert.ThrowsAsync<IOException>(() =>
            dispatch.RunPageAsync(Tenant, 2, 2, 1, 1, null, Token));
        Assert.Equal(First, Assert.Single(failed.Disposed));
        Assert.Equal(First, Assert.Single(failed.Requested));
    }

    [Fact]
    public async Task RejectsInconsistentQueueHealthBeforeAcknowledgingOrVisitingAnotherScope()
    {
        var discovery = new Discovery { Positions = [First, Second] };
        var invalid = new[]
        {
            new FeedbackExportQueueHealth(1, 0, 0, 0, 0, 0, 0, 0, 0),
            new FeedbackExportQueueHealth(0, -1, 1, 0, 0, 0, 0, 0, 0),
            new FeedbackExportQueueHealth(long.MaxValue, long.MaxValue, 1, 0, 0, 0, 0, 0, 0)
        };

        foreach (var health in invalid)
        {
            var factory = new Factory { Execute = (_, _) => new(default, default, health) };
            var dispatch = new FeedbackExportMaintenanceDispatch(discovery, factory);
            await Assert.ThrowsAsync<InvalidOperationException>(() =>
                dispatch.RunPageAsync(Tenant, 2, 2, 1, 1, null, Token));
            Assert.Equal(First, Assert.Single(factory.Requested));
            Assert.Equal(First, Assert.Single(factory.Disposed));
            Assert.Equal(0, factory.Active);
        }

        var valid = new FeedbackExportQueueHealth(2, 1, 0, 0, 0, 0, 0, 0, 1);
        var allowed = new Factory { Execute = (_, _) => new(default, default, valid) };
        var completed = await new FeedbackExportMaintenanceDispatch(discovery, allowed)
            .RunPageAsync(Tenant, 2, 2, 1, 1, null, Token);
        Assert.Equal(2, completed.Observations.Count);
        Assert.All(completed.Observations, observation => Assert.Equal(valid, observation.Receipt!.Value.Health));
        Assert.Equal(new FeedbackExportMaintenanceDispatchPosition(Second, null), completed.Continuation);
        Assert.Equal(allowed.Opened.ToArray(), allowed.Disposed.ToArray());
    }

    private sealed class Discovery : IFeedbackExportMaintenanceScopes
    {
        public IReadOnlyList<FeedbackExportMaintenanceScopePosition> Positions { get; set; } = [];
        public bool IgnorePaging { get; init; }
        public int Calls { get; private set; }

        public Task<IReadOnlyList<FeedbackExportMaintenanceScopePosition>> ListPageAsync(Guid tenantId,
            int maximumAttempts, FeedbackExportMaintenanceScopePosition? after, int limit, CancellationToken cancellationToken)
        {
            Calls++;
            return Task.FromResult(IgnorePaging ? Positions :
                Positions.Where(position => after is null || position.RequesterId.CompareTo(after.Value.RequesterId) > 0)
                    .Take(limit).ToArray());
        }
    }

    private sealed class Factory : IFeedbackExportMaintenanceScopeFactory
    {
        public List<FeedbackExportMaintenanceScopePosition> Requested { get; } = [];
        public List<FeedbackExportMaintenanceScopePosition> Opened { get; } = [];
        public List<FeedbackExportMaintenanceScopePosition> Disposed { get; } = [];
        public int Active { get; private set; }
        public Func<FeedbackExportMaintenanceScopePosition, bool> Denied { get; init; } = _ => false;
        public Func<FeedbackExportMaintenanceScopePosition, FeedbackExportRetiredClaim?, FeedbackExportMaintenancePassResult>
            Execute { get; init; } = (_, _) => default;
        public CancellationTokenSource? CancelOnExecution { get; init; }

        public Task<IFeedbackExportMaintenanceScope?> TryOpenAsync(FeedbackExportMaintenanceScopePosition position,
            CancellationToken token)
        {
            token.ThrowIfCancellationRequested();
            Assert.Equal(0, Active);
            Requested.Add(position);
            if (Denied(position))
                return Task.FromResult<IFeedbackExportMaintenanceScope?>(null);
            Opened.Add(position);
            Active++;
            return Task.FromResult<IFeedbackExportMaintenanceScope?>(new Scope(this, position));
        }

        private sealed class Scope(Factory owner, FeedbackExportMaintenanceScopePosition position)
            : IFeedbackExportMaintenanceScope
        {
            public Task<FeedbackExportMaintenancePassResult> RunAsync(int maximumAttempts,
                int reconciliationLimit, int cleanupLimit, FeedbackExportRetiredClaim? cleanupAfter, CancellationToken token)
            {
                Assert.Equal(position.MaximumAttempts, maximumAttempts);
                Assert.Equal(1, reconciliationLimit);
                Assert.Equal(1, cleanupLimit);
                Assert.Equal(1, owner.Active);
                owner.CancelOnExecution?.Cancel();
                return Task.FromResult(owner.Execute(position, cleanupAfter));
            }

            public ValueTask DisposeAsync()
            {
                Assert.Equal(1, owner.Active);
                owner.Active--;
                owner.Disposed.Add(position);
                return ValueTask.CompletedTask;
            }
        }
    }
}
