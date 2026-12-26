using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Security.Redaction;
using Coglatas.Domain.Entities;

namespace Coglatas.Application.SurveyFeedback.Csv;

/// <summary>
/// Inactive, explicitly tenant/requester-scoped discovery. Results are only
/// work candidates; they carry no authorization or claim ownership.
/// </summary>
public interface IFeedbackExportPendingWork
{
    Task<IReadOnlyList<FeedbackExportExecutionKey>> ListAsync(Guid tenantId, Guid requesterId,
        int maximumAttempts, int limit, CancellationToken token);
}

public enum FeedbackExportAttemptOutcome
{
    NoEligibleWork,
    Unavailable,
    Contended,
    AttemptLimitReached,
    Ready,
    RetryQueued,
    Failed
}

/// <summary>
/// Inactive one-request execution coordinator, not a scheduler, HTTP endpoint
/// or authority provider. Callers must use an isolated scoped unit of work
/// and supply approved retry and lease settings. No legacy request is
/// implicitly queued, and an uncertain write is never assumed successful.
/// </summary>
public sealed class FeedbackExportWorkExecutor(
    IFeedbackExportWorkSource source,
    IFeedbackExportExecutionStore executions,
    IFeedbackExportReservationStore reservations,
    FeedbackExportArtifactRenderer renderer,
    FeedbackExportArtifactStorage storage,
    IClock clock)
{
    public async Task<bool> TryQueueAuthorizedAsync(FeedbackExportExecutionKey key, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        if (!ValidKey(key) || await ReadAuthorizedAsync(key, null, token) is null)
            return false;

        return await executions.TryQueueAsync(key, token) is not null;
    }

    public async Task<FeedbackExportAttemptOutcome> RunOnceAsync(FeedbackExportExecutionKey key,
        TimeSpan lease, int maximumAttempts, CancellationToken token)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(lease, TimeSpan.FromTicks(10));
        ArgumentOutOfRangeException.ThrowIfLessThan(maximumAttempts, 1);
        token.ThrowIfCancellationRequested();
        if (!ValidKey(key))
            return FeedbackExportAttemptOutcome.Unavailable;

        var initial = await ReadAuthorizedAsync(key, null, token);
        if (initial is null)
            return FeedbackExportAttemptOutcome.Unavailable;
        var current = await executions.ReadAsync(key, token);
        if (current is null)
            return FeedbackExportAttemptOutcome.NoEligibleWork;
        if (!Matches(initial, key, current))
            return FeedbackExportAttemptOutcome.Unavailable;

        var now = clock.UtcNow;
        if (now >= current.ExpiresAtUtc || now < current.LastTransitionAtUtc ||
            current.State is not (SurveyFeedbackExportExecutionState.Queued or SurveyFeedbackExportExecutionState.Building) ||
            (current.State == SurveyFeedbackExportExecutionState.Building && current.ClaimExpiresAtUtc > now))
            return FeedbackExportAttemptOutcome.NoEligibleWork;
        if (current.AttemptCount >= maximumAttempts)
            return FeedbackExportAttemptOutcome.AttemptLimitReached;

        var claimed = await executions.TryClaimAsync(key, current.VersionNo, lease, token);
        if (claimed is null || claimed.ClaimToken is not { } claim ||
            claimed.VersionNo != checked(current.VersionNo + 1) ||
            claimed.AttemptCount != checked(current.AttemptCount + 1) ||
            !claimed.OwnsClaim(claim, clock.UtcNow) || !Matches(initial, key, claimed))
            return FeedbackExportAttemptOutcome.Contended;

        var input = await ReadAuthorizedAsync(key, claimed, token);
        if (input is null || !SameRequest(initial.Request, input.Request))
            return FeedbackExportAttemptOutcome.Unavailable;
        var checkpoint = await RefreshOwnedAsync(key, claimed, token);
        if (checkpoint is null)
            return FeedbackExportAttemptOutcome.Contended;

        var rendered = renderer.Render(input.Request, checkpoint, claim, input.Scope, input.Snapshot, input.Context, token);
        if (!rendered.IsSuccess)
            return await HandleFailureAsync(key, checkpoint, rendered.ErrorDetail?.Code, maximumAttempts, token);
        if (rendered.Value is not { } batch)
            return FeedbackExportAttemptOutcome.Unavailable;

        checkpoint = await RefreshOwnedAsync(key, checkpoint, token);
        if (checkpoint is null)
            return FeedbackExportAttemptOutcome.Contended;
        var planned = storage.Reserve(checkpoint, batch);
        if (!planned.IsSuccess)
            return await HandleFailureAsync(key, checkpoint, planned.ErrorDetail?.Code, maximumAttempts, token);
        if (planned.Value is not { } manifests)
            return FeedbackExportAttemptOutcome.Unavailable;

        // Durable reservations precede storage writes. Propagate unknown
        // commit outcomes; recovery must reconcile them on a fresh context.
        var reservation = await reservations.TryReserveAsync(key, checkpoint.VersionNo, claim, manifests, token);
        if (reservation is null || reservation.ExecutionVersionNo != checked(checkpoint.VersionNo + 1) ||
            !SameManifest(reservation.Artifacts, manifests))
            return FeedbackExportAttemptOutcome.Contended;
        var reserved = await executions.ReadAsync(key, token);
        if (reserved is null || !Matches(input, key, reserved) ||
            reserved.VersionNo != reservation.ExecutionVersionNo || !reserved.OwnsClaim(claim, clock.UtcNow))
            return FeedbackExportAttemptOutcome.Contended;

        var persisted = await reservations.ReadAsync(key, claim, token);
        if (!SameManifest(persisted, manifests))
            return FeedbackExportAttemptOutcome.Unavailable;
        var beforeWrite = await ReadAuthorizedAsync(key, reserved, token);
        if (beforeWrite is null || !SameRequest(input.Request, beforeWrite.Request))
            return FeedbackExportAttemptOutcome.Unavailable;
        checkpoint = await RefreshOwnedAsync(key, reserved, token);
        if (checkpoint is null)
            return FeedbackExportAttemptOutcome.Contended;

        // The current StageAsync returns immutable, claim-bound readback
        // evidence only after verifying all four stored artifacts.
        var staged = await storage.StageAsync(checkpoint, batch, persisted, token);
        if (!staged.IsSuccess)
            return await HandleFailureAsync(key, checkpoint, staged.ErrorDetail?.Code, maximumAttempts, token);
        if (staged.Value is not { } proof || proof.Key != key || proof.ClaimToken != claim ||
            !SameManifest(proof.Artifacts, persisted))
            return FeedbackExportAttemptOutcome.Unavailable;

        var beforeComplete = await ReadAuthorizedAsync(key, checkpoint, token);
        if (beforeComplete is null || !SameRequest(input.Request, beforeComplete.Request))
            return FeedbackExportAttemptOutcome.Unavailable;
        checkpoint = await RefreshOwnedAsync(key, checkpoint, token);
        if (checkpoint is null)
            return FeedbackExportAttemptOutcome.Contended;

        token.ThrowIfCancellationRequested();
        // The current store checks the expected version, locks the request
        // and complete reservation set, and samples time after the lock waits.
        // Ready is not delivery authority, and source/permission changes after
        // the last application recheck still require grant-side validation.
        var completed = await executions.TryCompleteAsync(key, checkpoint.VersionNo, claim, proof, token);
        return completed is { State: SurveyFeedbackExportExecutionState.Ready } &&
               completed.CompletedClaimToken == claim && completed.VersionNo == checked(checkpoint.VersionNo + 1) &&
               Matches(beforeComplete, key, completed) && SameManifest(completed.Artifacts, persisted)
            ? FeedbackExportAttemptOutcome.Ready
            : FeedbackExportAttemptOutcome.Contended;
    }

    private async Task<FeedbackExportWorkInput?> ReadAuthorizedAsync(FeedbackExportExecutionKey key,
        SurveyFeedbackExportExecution? execution, CancellationToken token)
    {
        var result = await source.ReadAsync(key, token);
        token.ThrowIfCancellationRequested();
        return result is { IsSuccess: true, Value: { } input } && Matches(input, key, execution) &&
               clock.UtcNow < input.Request.ExpiresAtUtc ? input : null;
    }

    private async Task<SurveyFeedbackExportExecution?> RefreshOwnedAsync(FeedbackExportExecutionKey key,
        SurveyFeedbackExportExecution expected, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        var fresh = await executions.ReadAsync(key, token);
        return fresh is not null && expected.ClaimToken is { } claim && fresh.VersionNo == expected.VersionNo &&
               fresh.TenantId == expected.TenantId && fresh.RequesterId == expected.RequesterId &&
               fresh.ExportRequestId == expected.ExportRequestId && fresh.PresentationId == expected.PresentationId &&
               fresh.WorkspaceSurveyPublicationId == expected.WorkspaceSurveyPublicationId && fresh.FormVersionId == expected.FormVersionId &&
               fresh.Mode == expected.Mode && fresh.SourceDigest == expected.SourceDigest &&
               fresh.ExpiresAtUtc == expected.ExpiresAtUtc && fresh.AttemptCount == expected.AttemptCount &&
               fresh.OwnsClaim(claim, clock.UtcNow) ? fresh : null;
    }

    private async Task<FeedbackExportAttemptOutcome> HandleFailureAsync(FeedbackExportExecutionKey key,
        SurveyFeedbackExportExecution expected, string? code, int maximumAttempts, CancellationToken token)
    {
        // An unavailable session or an unknown storage/commit exception
        // cannot establish a formal revocation. Do not guess or delete bytes.
        if (code is not ("ExportStorageUnavailable" or "ConcurrentModification" or "ValidationFailed" or
            "ExportTooLarge" or "ExportArtifactIntegrity" or "ExportFailed"))
            return FeedbackExportAttemptOutcome.Unavailable;
        if (await ReadAuthorizedAsync(key, expected, token) is null)
            return FeedbackExportAttemptOutcome.Unavailable;

        var current = await RefreshOwnedAsync(key, expected, token);
        if (current is null)
            return FeedbackExportAttemptOutcome.Contended;
        var claim = current.ClaimToken!.Value;
        var retry = (code is "ExportStorageUnavailable" or "ConcurrentModification") && current.AttemptCount < maximumAttempts;
        var result = retry
            ? await executions.TryReleaseAsync(key, current.VersionNo, claim, token)
            : await executions.TryFailAsync(key, current.VersionNo, claim, token);
        var state = retry ? SurveyFeedbackExportExecutionState.Queued : SurveyFeedbackExportExecutionState.Failed;
        return result is not null && result.State == state && result.VersionNo == checked(current.VersionNo + 1)
            ? retry ? FeedbackExportAttemptOutcome.RetryQueued : FeedbackExportAttemptOutcome.Failed
            : FeedbackExportAttemptOutcome.Contended;
    }

    private static bool ValidKey(FeedbackExportExecutionKey key) =>
        key.TenantId != Guid.Empty && key.RequesterId != Guid.Empty && key.ExportRequestId != Guid.Empty;

    private static bool Matches(FeedbackExportWorkInput input, FeedbackExportExecutionKey key,
        SurveyFeedbackExportExecution? execution) =>
        input.Request.TenantId == key.TenantId && input.Request.RequesterId == key.RequesterId &&
        input.Request.Id == key.ExportRequestId && input.Scope.Matches(input.Request) &&
        input.Context.TenantId == key.TenantId && input.Context.ActorId == key.RequesterId &&
        input.Context is { AuthorizationState: RedactionAuthorizationState.Allowed,
            Purpose: RedactionPurpose.ExportBuild, ModuleKey: "SurveyFeedback" } &&
        (execution is null || (execution.TenantId == key.TenantId && execution.RequesterId == key.RequesterId &&
            execution.ExportRequestId == key.ExportRequestId && execution.PresentationId == input.Request.PresentationId &&
            execution.WorkspaceSurveyPublicationId == input.Request.WorkspaceSurveyPublicationId &&
            execution.FormVersionId == input.Request.FormVersionId &&
            execution.Mode == input.Request.Mode && execution.SourceDigest == input.Request.SourceDigest &&
            execution.ExpiresAtUtc == input.Request.ExpiresAtUtc));

    private static bool SameRequest(SurveyFeedbackExportRequest left, SurveyFeedbackExportRequest right) =>
        left.Id == right.Id && left.TenantId == right.TenantId && left.RequesterId == right.RequesterId &&
        left.PresentationId == right.PresentationId && left.WorkspaceSurveyPublicationId == right.WorkspaceSurveyPublicationId &&
        left.FormDefinitionId == right.FormDefinitionId && left.FormVersionId == right.FormVersionId && left.Mode == right.Mode &&
        left.ColumnsJson == right.ColumnsJson && left.PublicationVersionRef == right.PublicationVersionRef &&
        left.SourceDigest == right.SourceDigest && left.ExpiresAtUtc == right.ExpiresAtUtc;

    private static bool SameManifest(IReadOnlyList<SurveyFeedbackExportArtifactManifest> left,
        IReadOnlyList<SurveyFeedbackExportArtifactManifest> right) =>
        left.Count == 4 && right.Count == 4 && left.Select(item => item.Format).Distinct().Count() == 4 &&
        right.Select(item => item.Format).Distinct().Count() == 4 &&
        left.OrderBy(item => item.Format).SequenceEqual(right.OrderBy(item => item.Format));
}
