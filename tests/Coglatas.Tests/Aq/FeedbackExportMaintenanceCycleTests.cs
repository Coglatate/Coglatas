using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Web.SurveyFeedback;

namespace Coglatas.Tests.Aq;

public sealed class FeedbackExportMaintenanceCycleTests
{
    private static readonly Guid Tenant = Guid.NewGuid();
    private static readonly FeedbackExportMaintenanceCyclePolicy Policy = new(Tenant, 3, 1, 2, 1, 2);
    private static readonly FeedbackExportMaintenanceScopePosition First =
        new(Tenant, new Guid("10000000-0000-0000-0000-000000000001"), 3);
    private static readonly FeedbackExportMaintenanceScopePosition Second =
        new(Tenant, new Guid("20000000-0000-0000-0000-000000000001"), 3);
    private static readonly FeedbackExportRetiredClaim Claim =
        new(new FeedbackExportExecutionKey(Tenant, First.RequesterId, Guid.NewGuid()), Guid.NewGuid());
    private static readonly FeedbackExportMaintenanceDispatchPosition Partial = new(First, Claim);
    private static readonly FeedbackExportMaintenanceDispatchPosition FirstEnd = new(First, null);
    private static readonly FeedbackExportMaintenanceDispatchPosition SecondEnd = new(Second, null);
    private static readonly CancellationToken Token = CancellationToken.None;

    [Fact]
    public async Task BoundsEachCycleAndResumesBeforeStartingAnotherSweep()
    {
        var pages = new ScriptedPages();
        pages.Results.Enqueue(PartialPage());
        pages.Results.Enqueue(FullPage(First));
        pages.Results.Enqueue(FullPage(Second, unavailable: true));
        pages.Results.Enqueue(EmptyPage());
        pages.Results.Enqueue(EmptyPage());
        var cycle = new FeedbackExportMaintenanceCycle(Policy, pages);

        Assert.Equal(new FeedbackExportMaintenanceCycleResult(2, 2, 0, false, false),
            await cycle.RunAsync(Token));
        Assert.Equal(new FeedbackExportMaintenanceCycleResult(2, 1, 1, true, false),
            await cycle.RunAsync(Token));
        Assert.Equal(new FeedbackExportMaintenanceCycleResult(1, 0, 0, true, false),
            await cycle.RunAsync(Token));
        Assert.Equal(new FeedbackExportMaintenanceDispatchPosition?[] { null, Partial, FirstEnd, SecondEnd, null },
            pages.Cursors.ToArray());
    }

    [Fact]
    public async Task UnavailableAuthorityPreservesTheAcknowledgedPosition()
    {
        var pages = new ScriptedPages();
        pages.Results.Enqueue(PartialPage());
        pages.Results.Enqueue(null);
        pages.Results.Enqueue(FullPage(First));
        pages.Results.Enqueue(EmptyPage());
        var cycle = new FeedbackExportMaintenanceCycle(Policy, pages);

        Assert.Equal(new FeedbackExportMaintenanceCycleResult(1, 1, 0, false, true),
            await cycle.RunAsync(Token));
        Assert.Equal(new FeedbackExportMaintenanceCycleResult(2, 1, 0, true, false),
            await cycle.RunAsync(Token));
        Assert.Equal(new FeedbackExportMaintenanceDispatchPosition?[] { null, Partial, Partial, FirstEnd },
            pages.Cursors.ToArray());
    }

    [Fact]
    public async Task RejectsLostOrNonAdvancingContinuationWithoutAcknowledgingThePage()
    {
        var pages = new ScriptedPages();
        pages.Results.Enqueue(PartialPage());
        pages.Results.Enqueue(PartialPage());
        pages.Results.Enqueue(EmptyPage());
        pages.Results.Enqueue(new FeedbackExportMaintenanceDispatchResult(
            [new(First, new FeedbackExportMaintenancePassResult(default, new(1, 1, 0, Claim), default))], null));
        pages.Results.Enqueue(FullPage(First));
        pages.Results.Enqueue(EmptyPage());
        var cycle = new FeedbackExportMaintenanceCycle(Policy, pages);

        await Assert.ThrowsAsync<InvalidOperationException>(() => cycle.RunAsync(Token));
        await Assert.ThrowsAsync<InvalidOperationException>(() => cycle.RunAsync(Token));
        await Assert.ThrowsAsync<InvalidOperationException>(() => cycle.RunAsync(Token));
        Assert.Equal(new FeedbackExportMaintenanceCycleResult(2, 1, 0, true, false),
            await cycle.RunAsync(Token));
        Assert.Equal(new FeedbackExportMaintenanceDispatchPosition?[]
            { null, Partial, Partial, Partial, Partial, FirstEnd }, pages.Cursors.ToArray());
    }

    [Fact]
    public async Task RejectsWrongScopeAndInvalidPolicyBeforeSchedulingWork()
    {
        var pages = new ScriptedPages();
        Assert.Throws<ArgumentException>(() => new FeedbackExportMaintenanceCycle(Policy with { TenantId = Guid.Empty }, pages));
        Assert.Throws<ArgumentOutOfRangeException>(() => new FeedbackExportMaintenanceCycle(Policy with { PagesPerCycle = 101 }, pages));
        Assert.Throws<ArgumentOutOfRangeException>(() => new FeedbackExportMaintenanceCycle(Policy with { CleanupLimit = 0 }, pages));
        Assert.Empty(pages.Cursors);

        pages.Results.Enqueue(FullPage(First with { TenantId = Guid.NewGuid() }));
        var cycle = new FeedbackExportMaintenanceCycle(Policy, pages);
        await Assert.ThrowsAsync<InvalidOperationException>(() => cycle.RunAsync(Token));
        pages.Results.Enqueue(EmptyPage());
        Assert.True((await cycle.RunAsync(Token)).SweepCompleted);
        Assert.Equal(new FeedbackExportMaintenanceDispatchPosition?[] { null, null }, pages.Cursors.ToArray());
    }

    [Fact]
    public async Task RejectsConcurrentCyclesAndPropagatesCancellationWithoutAcknowledgement()
    {
        var pages = new BlockingPages();
        var cycle = new FeedbackExportMaintenanceCycle(Policy, pages);
        using var cancellation = new CancellationTokenSource();
        var active = cycle.RunAsync(cancellation.Token);
        await pages.Started.Task.WaitAsync(TimeSpan.FromSeconds(10));
        try
        {
            await Assert.ThrowsAsync<InvalidOperationException>(() => cycle.RunAsync(Token));
        }
        finally
        {
            await cancellation.CancelAsync();
        }

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => active);
        Assert.True(pages.Exited.Task.IsCompletedSuccessfully);
        Assert.Equal(1, pages.Calls);
    }

    [Fact]
    public async Task WorkerStopsAnInFlightPageAndDoesNotStartAnother()
    {
        var pages = new BlockingPages();
        var cycle = new FeedbackExportMaintenanceCycle(Policy, pages);
        using var worker = new FeedbackExportMaintenanceWorker(cycle, TimeSpan.FromHours(1), TimeProvider.System);
        await worker.StartAsync(Token);
        try
        {
            await pages.Started.Task.WaitAsync(TimeSpan.FromSeconds(10));
            Assert.Equal(1, pages.Calls);
        }
        finally
        {
            using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(10));
            await worker.StopAsync(stop.Token);
        }

        Assert.True(pages.Exited.Task.IsCompletedSuccessfully);
        Assert.Equal(1, pages.Calls);
    }

    private static FeedbackExportMaintenanceDispatchResult PartialPage() =>
        new([new(First, new FeedbackExportMaintenancePassResult(default, new(1, 1, 0, Claim), default))], Partial);

    private static FeedbackExportMaintenanceDispatchResult FullPage(FeedbackExportMaintenanceScopePosition scope,
        bool unavailable = false) =>
        new([new(scope, unavailable ? null : default(FeedbackExportMaintenancePassResult))], new(scope, null));

    private static FeedbackExportMaintenanceDispatchResult EmptyPage() => new([], null);

    private sealed class ScriptedPages : IFeedbackExportMaintenanceTenantPageRunner
    {
        public Queue<FeedbackExportMaintenanceDispatchResult?> Results { get; } = new();
        public List<FeedbackExportMaintenanceDispatchPosition?> Cursors { get; } = [];

        public Task<FeedbackExportMaintenanceDispatchResult?> TryRunPageAsync(
            FeedbackExportMaintenanceCyclePolicy policy, FeedbackExportMaintenanceDispatchPosition? after,
            CancellationToken token)
        {
            token.ThrowIfCancellationRequested();
            Assert.Equal(Policy, policy);
            Cursors.Add(after);
            return Task.FromResult(Results.Dequeue());
        }
    }

    private sealed class BlockingPages : IFeedbackExportMaintenanceTenantPageRunner
    {
        public TaskCompletionSource Started { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Exited { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public int Calls { get; private set; }

        public async Task<FeedbackExportMaintenanceDispatchResult?> TryRunPageAsync(
            FeedbackExportMaintenanceCyclePolicy policy, FeedbackExportMaintenanceDispatchPosition? after,
            CancellationToken token)
        {
            Calls++;
            Started.TrySetResult();
            try
            {
                await Task.Delay(Timeout.InfiniteTimeSpan, token);
                return null;
            }
            finally
            {
                Exited.TrySetResult();
            }
        }
    }
}
