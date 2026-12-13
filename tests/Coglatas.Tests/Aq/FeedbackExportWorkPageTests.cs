using Coglatas.Application.SurveyFeedback.Csv;

namespace Coglatas.Tests.Aq;

public sealed class FeedbackExportWorkPageTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 1, 12, 0, 0, TimeSpan.Zero);
    private static readonly TimeSpan Lease = TimeSpan.FromMinutes(2);

    [Fact]
    public async Task RejectsMalformedPageBeforeOpeningAnyAttemptScope()
    {
        var first = Position(Guid.NewGuid(), Guid.NewGuid(), 1);
        var second = Position(first.Key.TenantId, first.Key.RequesterId, 2);
        var source = new FixedPage();
        var factory = new RecordingFactory();
        var worker = new FeedbackExportWorkPage(source, factory);
        var tenant = first.Key.TenantId;
        var requester = first.Key.RequesterId;
        var token = CancellationToken.None;
        foreach (var page in new[]
        {
            new[] { first, second with { Key = second.Key with { TenantId = Guid.NewGuid() } } },
            new[] { first, second with { MaximumAttempts = 3 } },
            new[] { first, first with { ExpiresAtUtc = first.ExpiresAtUtc.AddMinutes(1) } },
            new[] { second, first },
            new[] { first, default(FeedbackExportPendingWorkPosition) },
            new[] { first, second with { ExpiresAtUtc = second.ExpiresAtUtc.AddTicks(1) } }
        })
        {
            source.Page = page;
            await Assert.ThrowsAsync<InvalidOperationException>(() =>
                worker.RunPageAsync(tenant, requester, Lease, 2, null, 2, token));
        }

        source.Page = [first, second];
        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            worker.RunPageAsync(tenant, requester, Lease, 2, null, 1, token));
        source.Page = [first with { ExpiresAtUtc = first.ExpiresAtUtc.AddMinutes(1) }];
        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            worker.RunPageAsync(tenant, requester, Lease, 2, first, 1, token));
        await Assert.ThrowsAsync<ArgumentException>(() =>
            worker.RunPageAsync(tenant, requester, Lease, 2, first with { MaximumAttempts = 3 }, 1, token));
        await Assert.ThrowsAsync<ArgumentOutOfRangeException>(() =>
            worker.RunPageAsync(tenant, requester, Lease, 2, null, 101, token));
        await Assert.ThrowsAsync<ArgumentOutOfRangeException>(() =>
            worker.RunPageAsync(tenant, requester, TimeSpan.Zero, 2, null, 1, token));
        Assert.Empty(factory.Opened);
    }

    [Fact]
    public async Task CountsEveryKnownOutcomeAndDisposesEachScopeBeforeOpeningTheNext()
    {
        var tenant = Guid.NewGuid();
        var requester = Guid.NewGuid();
        var outcomes = Enum.GetValues<FeedbackExportAttemptOutcome>();
        var positions = outcomes.Select((_, index) => Position(tenant, requester, index + 1)).ToArray();
        var source = new FixedPage { Page = positions };
        var byKey = positions.Zip(outcomes).ToDictionary(pair => pair.First.Key, pair => pair.Second);
        var factory = new RecordingFactory { Outcome = key => byKey[key] };
        var worker = new FeedbackExportWorkPage(source, factory);
        var result = await worker.RunPageAsync(tenant, requester, Lease, 2, null, positions.Length, CancellationToken.None);

        Assert.Equal(new FeedbackExportWorkPageResult(7, 1, 1, 1, 1, 1, 1, 1, positions[^1]), result);
        Assert.Equal(positions.Select(item => item.Key).ToArray(), factory.Opened.ToArray());
        Assert.Equal(factory.Opened.ToArray(), factory.Disposed.ToArray());
        Assert.Equal(0, factory.Active);
    }

    [Fact]
    public async Task CancellationAndUnknownOutcomesDisposeTheAttemptWithoutVisitingLaterCandidates()
    {
        var first = Position(Guid.NewGuid(), Guid.NewGuid(), 1);
        var second = Position(first.Key.TenantId, first.Key.RequesterId, 2);
        var source = new FixedPage { Page = [first, second] };
        using var cancelled = new CancellationTokenSource();
        var token = cancelled.Token;
        var factory = new RecordingFactory
        {
            CancelOnAttempt = cancelled,
            Outcome = _ => FeedbackExportAttemptOutcome.Ready
        };
        var worker = new FeedbackExportWorkPage(source, factory);
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
            worker.RunPageAsync(first.Key.TenantId, first.Key.RequesterId, Lease, 2, null, 2, token));
        Assert.Equal(first.Key, Assert.Single(factory.Opened));
        Assert.Equal(first.Key, Assert.Single(factory.Disposed));
        Assert.Equal(0, factory.Active);

        var invalid = new RecordingFactory { Outcome = _ => (FeedbackExportAttemptOutcome)int.MaxValue };
        worker = new FeedbackExportWorkPage(source, invalid);
        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            worker.RunPageAsync(first.Key.TenantId, first.Key.RequesterId, Lease, 2, null, 2, CancellationToken.None));
        Assert.Equal(first.Key, Assert.Single(invalid.Opened));
        Assert.Equal(first.Key, Assert.Single(invalid.Disposed));
        Assert.Equal(0, invalid.Active);

        var interrupted = new RecordingFactory { Outcome = _ => throw new IOException("Synthetic uncertain attempt.") };
        worker = new FeedbackExportWorkPage(source, interrupted);
        await Assert.ThrowsAsync<IOException>(() =>
            worker.RunPageAsync(first.Key.TenantId, first.Key.RequesterId, Lease, 2, null, 2, CancellationToken.None));
        Assert.Equal(first.Key, Assert.Single(interrupted.Opened));
        Assert.Equal(first.Key, Assert.Single(interrupted.Disposed));
        Assert.Equal(0, interrupted.Active);
    }

    private static FeedbackExportPendingWorkPosition Position(Guid tenant, Guid requester, int index) =>
        new(new FeedbackExportExecutionKey(tenant, requester, Guid.NewGuid()), Now.AddMinutes(index), 2);

    private sealed class FixedPage : IFeedbackExportPendingWorkPages
    {
        public IReadOnlyList<FeedbackExportPendingWorkPosition> Page { get; set; } = [];

        public Task<IReadOnlyList<FeedbackExportPendingWorkPosition>> ListPageAsync(Guid tenantId, Guid requesterId,
            int maximumAttempts, FeedbackExportPendingWorkPosition? after, int limit, CancellationToken token) =>
            Task.FromResult(Page);
    }

    private sealed class RecordingFactory : IFeedbackExportWorkAttemptScopeFactory
    {
        public List<FeedbackExportExecutionKey> Opened { get; } = [];
        public List<FeedbackExportExecutionKey> Disposed { get; } = [];
        public int Active { get; private set; }
        public CancellationTokenSource? CancelOnAttempt { get; init; }
        public Func<FeedbackExportExecutionKey, FeedbackExportAttemptOutcome> Outcome { get; init; } =
            _ => FeedbackExportAttemptOutcome.NoEligibleWork;

        public Task<IFeedbackExportWorkAttemptScope> OpenAsync(FeedbackExportExecutionKey key, CancellationToken token)
        {
            token.ThrowIfCancellationRequested();
            Assert.Equal(0, Active);
            Opened.Add(key);
            Active++;
            return Task.FromResult<IFeedbackExportWorkAttemptScope>(new Attempt(this, key));
        }

        private sealed class Attempt(RecordingFactory owner, FeedbackExportExecutionKey key) : IFeedbackExportWorkAttemptScope
        {
            public Task<FeedbackExportAttemptOutcome> RunOnceAsync(TimeSpan lease, int maximumAttempts, CancellationToken token)
            {
                Assert.Equal(Lease, lease);
                Assert.Equal(2, maximumAttempts);
                Assert.Equal(1, owner.Active);
                owner.CancelOnAttempt?.Cancel();
                return Task.FromResult(owner.Outcome(key));
            }

            public ValueTask DisposeAsync()
            {
                Assert.Equal(1, owner.Active);
                owner.Active--;
                owner.Disposed.Add(key);
                return ValueTask.CompletedTask;
            }
        }
    }
}
