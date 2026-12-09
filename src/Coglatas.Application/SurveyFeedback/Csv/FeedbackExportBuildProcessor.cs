using Coglatas.Application.Common.Interfaces;
using Coglatas.Domain.Entities;

namespace Coglatas.Application.SurveyFeedback.Csv;

public enum FeedbackExportBuildOutcome
{
    StagedAwaitingCompletion,
    AuthorityOrSourceRejected,
    ClaimUnavailable,
    RenderRejected,
    ReservationUnavailable,
    StorageUnavailable
}

public sealed record FeedbackExportBuildReceipt(
    FeedbackExportBuildOutcome Outcome, long? ExecutionVersionNo = null, Guid? ClaimToken = null);

/// <summary>
/// One inactive, explicitly scoped worker attempt. It claims an existing
/// queued or recoverable execution; resolves the original requester's
/// authority; renders, durably reserves and stages the four formats; and
/// checks current source/authority again. No scheduler, queue admission,
/// session impersonation, audit success or delivery is provided here.
/// Ready remains a separate authority/audit completion boundary.
/// </summary>
public sealed class FeedbackExportBuildProcessor(
    IFeedbackExportExecutionStore executions,
    IFeedbackExportReservationStore reservations,
    FeedbackExportBuildAuthority authority,
    FeedbackExportArtifactRenderer renderer,
    FeedbackExportArtifactStorage storage,
    IClock clock)
{
    private static readonly TimeSpan Lease = TimeSpan.FromMinutes(2);

    public async Task<FeedbackExportBuildReceipt> TryStageAsync(
        FeedbackExportExecutionKey key, long expectedVersion, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        var initial = await authority.ResolveAsync(key, token);
        if (!initial.IsSuccess)
            return new(FeedbackExportBuildOutcome.AuthorityOrSourceRejected);

        var claimed = await executions.TryClaimAsync(key, expectedVersion, Lease, token);
        if (claimed is null || claimed.ClaimToken is not { } claim ||
            !claimed.OwnsClaim(claim, clock.UtcNow))
            return new(FeedbackExportBuildOutcome.ClaimUnavailable);

        // Read freshly authorized persisted data after acquiring the claim,
        // not the pre-claim projection. The renderer checks request identity
        // and the immutable source digest against the execution.
        var source = await authority.ResolveAsync(key, token);
        if (!source.IsSuccess)
            return Receipt(FeedbackExportBuildOutcome.AuthorityOrSourceRejected, claimed);

        var authorized = source.Value!;
        var rendered = renderer.Render(authorized.Request, claimed, claim, authorized.Scope,
            authorized.Snapshot, authorized.RedactionContext, token);
        if (!rendered.IsSuccess)
            return Receipt(FeedbackExportBuildOutcome.RenderRejected, claimed);

        var batch = rendered.Value!;
        var proposed = storage.Reserve(claimed, batch);
        if (!proposed.IsSuccess)
            return Receipt(FeedbackExportBuildOutcome.RenderRejected, claimed);

        // Persist all identities before making any provider write. A lost or
        // uncertain reservation is never repaired by inventing new identities
        // on the same claim. Recovery must reconcile or acquire a fresh claim.
        var reserved = await reservations.TryReserveAsync(key, claimed.VersionNo, claim, proposed.Value!, token);
        if (reserved is null)
            return Receipt(FeedbackExportBuildOutcome.ReservationUnavailable, claimed);

        if (!await StillAuthorizedAsync(key, token))
            return new(FeedbackExportBuildOutcome.AuthorityOrSourceRejected, reserved.ExecutionVersionNo, claim);

        var pending = await executions.ReadAsync(key, token);
        if (pending is null || pending.VersionNo != reserved.ExecutionVersionNo ||
            !pending.OwnsClaim(claim, clock.UtcNow))
            return new(FeedbackExportBuildOutcome.ClaimUnavailable, reserved.ExecutionVersionNo, claim);

        var staged = await storage.StageAsync(pending, batch, reserved.Artifacts, token);
        if (!staged.IsSuccess)
            return Receipt(FeedbackExportBuildOutcome.StorageUnavailable, pending);

        if (!await StillAuthorizedAsync(key, token))
            return Receipt(FeedbackExportBuildOutcome.AuthorityOrSourceRejected, pending);

        var current = await executions.ReadAsync(key, token);
        if (current is null || current.VersionNo != pending.VersionNo ||
            !current.OwnsClaim(claim, clock.UtcNow))
            return Receipt(FeedbackExportBuildOutcome.ClaimUnavailable, pending);

        // A staged receipt is not Ready. Do not call the completion store
        // until its current-authority and audit boundary is implemented.
        return Receipt(FeedbackExportBuildOutcome.StagedAwaitingCompletion, current);
    }

    private async Task<bool> StillAuthorizedAsync(FeedbackExportExecutionKey key, CancellationToken token) =>
        (await authority.ResolveAsync(key, token)).IsSuccess;

    private static FeedbackExportBuildReceipt Receipt(FeedbackExportBuildOutcome outcome,
        SurveyFeedbackExportExecution execution) => new(outcome, execution.VersionNo, execution.ClaimToken);
}
