using Coglatas.Application.Common;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;

namespace Coglatas.Tests.Aq;

public sealed class FeedbackExportCleanupSweepTests
{
    [Fact]
    public async Task RejectsMalformedPageBeforeAnyRetirementOrStorageCall()
    {
        var tenant = Guid.NewGuid();
        var requester = Guid.NewGuid();
        var first = new FeedbackExportRetiredClaim(new FeedbackExportExecutionKey(tenant, requester,
            Guid.Parse("00000000-0000-0000-0000-000000000001")), Guid.NewGuid());
        var second = first with { Key = first.Key with { ExportRequestId = Guid.Parse("00000000-0000-0000-0000-000000000002") } };
        var inventory = new EmptyInventory();
        var storage = new UnexpectedStorage();
        var source = new FixedPage();
        var sweep = new FeedbackExportCleanupSweep(source, new FeedbackExportClaimCleanup(inventory, storage));
        var token = CancellationToken.None;

        foreach (var page in new[]
        {
            new[] { first, second with { Key = second.Key with { TenantId = Guid.NewGuid() } } },
            new[] { first, first },
            new[] { second, first },
            new[] { first, default(FeedbackExportRetiredClaim) }
        })
        {
            source.Page = page;
            await Assert.ThrowsAsync<InvalidOperationException>(() => sweep.ReconcilePageAsync(tenant, requester, null, 2, token));
        }

        source.Page = [first, second];
        await Assert.ThrowsAsync<InvalidOperationException>(() => sweep.ReconcilePageAsync(tenant, requester, null, 1, token));
        source.Page = [first];
        await Assert.ThrowsAsync<InvalidOperationException>(() => sweep.ReconcilePageAsync(tenant, requester, first, 1, token));
        await Assert.ThrowsAsync<ArgumentException>(() => sweep.ReconcilePageAsync(tenant, requester,
            first with { Key = first.Key with { RequesterId = Guid.NewGuid() } }, 1, token));
        await Assert.ThrowsAsync<ArgumentOutOfRangeException>(() => sweep.ReconcilePageAsync(tenant, requester, null, 0, token));
        await Assert.ThrowsAsync<ArgumentOutOfRangeException>(() => sweep.ReconcilePageAsync(tenant, requester, null, 101, token));
        Assert.Equal(0, inventory.Reads);

        // A valid discovery result without retirement proof is a no-op,
        // not an instruction to delete or evidence that any bytes were removed.
        Assert.Equal(new FeedbackExportCleanupSweepResult(1, 1, 0, first),
            await sweep.ReconcilePageAsync(tenant, requester, null, 1, token));
        Assert.Equal(1, inventory.Reads);
    }

    [Fact]
    public async Task CancellationDoesNotReturnAnAcknowledgedPage()
    {
        var key = new FeedbackExportExecutionKey(Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid());
        var candidate = new FeedbackExportRetiredClaim(key, Guid.NewGuid());
        using var cancellation = new CancellationTokenSource();
        var inventory = new EmptyInventory { AfterRead = cancellation.Cancel };
        var source = new FixedPage { Page = [candidate] };
        var sweep = new FeedbackExportCleanupSweep(source,
            new FeedbackExportClaimCleanup(inventory, new UnexpectedStorage()));

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => sweep.ReconcilePageAsync(
            key.TenantId, key.RequesterId, null, 1, cancellation.Token));
        Assert.Equal(1, inventory.Reads);
    }

    private sealed class FixedPage : IFeedbackExportRetiredClaims
    {
        public IReadOnlyList<FeedbackExportRetiredClaim> Page { get; set; } = [];

        public Task<IReadOnlyList<FeedbackExportRetiredClaim>> ListAsync(Guid tenantId, Guid requesterId,
            FeedbackExportRetiredClaim? after, int limit, CancellationToken cancellationToken) => Task.FromResult(Page);
    }

    private sealed class EmptyInventory : IFeedbackExportCleanupInventory
    {
        public int Reads { get; private set; }
        public Action? AfterRead { get; init; }

        public Task<IReadOnlyList<SurveyFeedbackExportArtifactManifest>> ReadRetiredClaimAsync(
            FeedbackExportExecutionKey key, Guid claimToken, CancellationToken cancellationToken)
        {
            Reads++;
            AfterRead?.Invoke();
            return Task.FromResult<IReadOnlyList<SurveyFeedbackExportArtifactManifest>>([]);
        }
    }

    private sealed class UnexpectedStorage : IFeedbackExportClaimStorage
    {
        public Task<Result> SealAndDeleteAsync(FeedbackExportExecutionKey key, Guid claimToken,
            IReadOnlyList<SurveyFeedbackExportArtifactManifest> artifacts, CancellationToken cancellationToken) =>
            throw new InvalidOperationException("Storage must not be called without retirement proof.");
    }
}
