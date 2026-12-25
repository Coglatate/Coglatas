using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Microsoft.EntityFrameworkCore;
using static Coglatas.Infrastructure.Persistence.Configurations.FeedbackExportExecutionColumns;

namespace Coglatas.Infrastructure.Persistence.SurveyFeedback;

/// <summary>
/// Stores an inactive execution checkpoint on the existing immutable request.
/// Completion binds a verified artifact set to this claim's reservations. No
/// tenant bypass, request creation, worker registration or delivery is provided.
/// Mutations lock the request before evaluating clock boundaries and use a
/// version-conditioned update to fence stale callers.
/// </summary>
public sealed class EfFeedbackExportExecutionStore(AppDbContext dbContext, IClock clock)
    : IFeedbackExportExecutionStore
{
    public async Task<SurveyFeedbackExportExecution?> ReadAsync(FeedbackExportExecutionKey key, CancellationToken token)
    {
        var row = await LoadAsync(key, token);
        return row is null ? null : Restore(row);
    }

    internal async Task<SurveyFeedbackExportExecution?> ReadForUpdateAsync(
        FeedbackExportExecutionKey key, CancellationToken token, FeedbackExportScope? expectedScope = null)
    {
        if (dbContext.Database.CurrentTransaction is null)
            throw new InvalidOperationException("An export checkpoint lock requires a transaction.");

        var row = await LoadAsync(key, token, lockForUpdate: true);
        return row is null || expectedScope is not null && !expectedScope.Matches(row.Request) ? null : Restore(row);
    }

    public Task<SurveyFeedbackExportExecution?> TryQueueAsync(
        FeedbackExportExecutionKey key, CancellationToken token) =>
        MutateAsync(key, null, (row, now) => row.Request.ExpiresAtUtc > now
            ? SurveyFeedbackExportExecution.Queue(row.Request, now)
            : null, token);

    public Task<SurveyFeedbackExportExecution?> TryClaimAsync(FeedbackExportExecutionKey key, long expectedVersion,
        TimeSpan lease, CancellationToken token) =>
        AdvanceAsync(key, expectedVersion, (state, now) => state.TryClaim(now, NormalizeLease(lease)), token);

    public Task<SurveyFeedbackExportExecution?> TryRenewAsync(FeedbackExportExecutionKey key, long expectedVersion,
        Guid claimToken, TimeSpan lease, CancellationToken token) =>
        AdvanceAsync(key, expectedVersion, (state, now) => state.TryRenewClaim(claimToken, now, NormalizeLease(lease)), token);

    public async Task<SurveyFeedbackExportExecution?> TryCompleteAsync(FeedbackExportExecutionKey key,
        long expectedVersion, Guid claimToken, VerifiedFeedbackExportArtifacts verified, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        ArgumentNullException.ThrowIfNull(verified);
        if (!IsCurrentScope(key) || verified.Key != key || verified.ClaimToken != claimToken || claimToken == Guid.Empty)
            return null;

        await using var transaction = dbContext.Database.CurrentTransaction is null
            ? await dbContext.Database.BeginTransactionAsync(token)
            : null;
        var row = await LoadAsync(key, token, lockForUpdate: true);
        if (row is null || row.VersionNo != expectedVersion || Restore(row) is not { } current)
            return null;

        // Lock the complete reservation set until commit. Completed reservations
        // are immutable; old, uncompleted claims remain available for cleanup.
        // A storage receipt alone can never create or replace this durable set.
        var reserved = await dbContext.Set<SurveyFeedbackExportArtifactReservation>().FromSql($"""
                SELECT * FROM survey_feedback_export_artifact_reservations
                WHERE "TenantId" = {key.TenantId} AND "RequesterId" = {key.RequesterId}
                    AND "ExportRequestId" = {key.ExportRequestId} AND "ClaimToken" = {claimToken}
                FOR SHARE
                """).AsNoTracking()
            .Where(item => item.TenantId == key.TenantId && item.RequesterId == key.RequesterId &&
                item.ExportRequestId == key.ExportRequestId && item.ClaimToken == claimToken)
            .OrderBy(item => item.Format).Take(5).ToArrayAsync(token);
        var manifests = reserved.Select(item => item.ToManifest()).ToArray();
        if (manifests.Length != 4 ||
            !manifests.SequenceEqual(verified.Artifacts.OrderBy(item => item.Format)))
            return null;

        // The request lock may have been held until the lease or request
        // expired. Evaluate ownership after all database reads and lock waits.
        var now = CurrentTime();
        if (reserved.Any(item => item.ReservedAtUtc > now))
            return null;
        var next = current.TryComplete(claimToken, now, manifests);
        var persisted = next is null ? null : await PersistAsync(key, expectedVersion, next, token);
        if (persisted is not null && transaction is not null)
            await transaction.CommitAsync(token);
        return persisted;
    }

    public Task<SurveyFeedbackExportExecution?> TryReleaseAsync(FeedbackExportExecutionKey key, long expectedVersion,
        Guid claimToken, CancellationToken token) =>
        AdvanceAsync(key, expectedVersion, (state, now) => state.TryReleaseForRetry(claimToken, now), token);

    public Task<SurveyFeedbackExportExecution?> TryFailAsync(FeedbackExportExecutionKey key, long expectedVersion,
        Guid claimToken, CancellationToken token) =>
        AdvanceAsync(key, expectedVersion, (state, now) => state.TryFail(claimToken, now), token);

    public Task<SurveyFeedbackExportExecution?> TryCancelAsync(FeedbackExportExecutionKey key, long expectedVersion,
        CancellationToken token) =>
        AdvanceAsync(key, expectedVersion, (state, now) => state.TryCancel(now), token);

    public Task<SurveyFeedbackExportExecution?> TryRevokeAsync(FeedbackExportExecutionKey key, long expectedVersion,
        CancellationToken token) =>
        AdvanceAsync(key, expectedVersion, (state, now) => state.TryRevoke(now), token);

    public Task<SurveyFeedbackExportExecution?> TryExpireAsync(FeedbackExportExecutionKey key, long expectedVersion,
        CancellationToken token) =>
        AdvanceAsync(key, expectedVersion, (state, now) => state.TryExpire(now), token);

    internal Task<SurveyFeedbackExportExecution?> TryReconcileAsync(FeedbackExportExecutionKey key, long expectedVersion,
        int maximumAttempts, CancellationToken token) =>
        AdvanceAsync(key, expectedVersion, (state, now) => state.TryExpire(now) ??
            state.TryFailExhausted(maximumAttempts, now), token);

    private Task<SurveyFeedbackExportExecution?> AdvanceAsync(FeedbackExportExecutionKey key,
        long expectedVersion, Func<SurveyFeedbackExportExecution, DateTimeOffset, SurveyFeedbackExportExecution?> transition,
        CancellationToken token) =>
        MutateAsync(key, expectedVersion, (row, now) => Restore(row) is { } current
            ? transition(current, now)
            : null, token);

    private async Task<SurveyFeedbackExportExecution?> MutateAsync(FeedbackExportExecutionKey key,
        long? expectedVersion, Func<StoredCheckpoint, DateTimeOffset, SurveyFeedbackExportExecution?> transition,
        CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        if (!IsCurrentScope(key))
            return null;

        await using var transaction = dbContext.Database.CurrentTransaction is null
            ? await dbContext.Database.BeginTransactionAsync(token)
            : null;
        var row = await LoadAsync(key, token, lockForUpdate: true);
        if (row is null || row.VersionNo != expectedVersion)
            return null;

        // A writer may have held the row past the claim or request deadline.
        // Sample the clock only after PostgreSQL has granted the row lock.
        var next = transition(row, CurrentTime());
        var persisted = next is null ? null : await PersistAsync(key, expectedVersion, next, token);
        if (persisted is not null && transaction is not null)
            await transaction.CommitAsync(token);
        return persisted;
    }

    private async Task<SurveyFeedbackExportExecution?> PersistAsync(FeedbackExportExecutionKey key,
        long? expectedVersion, SurveyFeedbackExportExecution next, CancellationToken token)
    {
        if (!IsCurrentScope(key) || next.VersionNo != checked((expectedVersion ?? 0) + 1))
            return null;

        var affected = await Scoped(key).Where(row =>
                EF.Property<long?>(row, VersionColumn) == expectedVersion &&
                row.PresentationId == next.PresentationId && row.WorkspaceSurveyPublicationId == next.WorkspaceSurveyPublicationId &&
                row.FormVersionId == next.FormVersionId && row.Mode == next.Mode &&
                row.SourceDigest == next.SourceDigest && row.ExpiresAtUtc == next.ExpiresAtUtc)
            .ExecuteUpdateAsync(setters => setters
                .SetProperty(row => EF.Property<int?>(row, StateColumn), (int?)next.State)
                .SetProperty(row => EF.Property<long?>(row, VersionColumn), next.VersionNo)
                .SetProperty(row => EF.Property<int?>(row, AttemptColumn), next.AttemptCount)
                .SetProperty(row => EF.Property<Guid?>(row, ClaimColumn), next.ClaimToken)
                .SetProperty(row => EF.Property<DateTimeOffset?>(row, LeaseColumn), next.ClaimExpiresAtUtc)
                .SetProperty(row => EF.Property<Guid?>(row, CompletedClaimColumn), next.CompletedClaimToken)
                .SetProperty(row => EF.Property<DateTimeOffset?>(row, CompletedAtColumn), next.CompletedAtUtc)
                .SetProperty(row => EF.Property<DateTimeOffset?>(row, TransitionColumn), next.LastTransitionAtUtc),
                token);
        return affected == 1 ? next : null;
    }

    private async Task<StoredCheckpoint?> LoadAsync(FeedbackExportExecutionKey key, CancellationToken token,
        bool lockForUpdate = false)
    {
        token.ThrowIfCancellationRequested();
        if (!IsCurrentScope(key))
            return null;

        // One statement gives the checkpoint and its completion-bound artifacts
        // the same database snapshot, including when a terminal transition races
        // a read. Do not split this projection into separate queries.
        return await Scoped(key, lockForUpdate).AsNoTracking().AsSingleQuery().Select(row => new StoredCheckpoint(row,
                EF.Property<int?>(row, StateColumn), EF.Property<long?>(row, VersionColumn),
                EF.Property<int?>(row, AttemptColumn), EF.Property<Guid?>(row, ClaimColumn),
                EF.Property<DateTimeOffset?>(row, LeaseColumn), EF.Property<DateTimeOffset?>(row, TransitionColumn),
                EF.Property<Guid?>(row, CompletedClaimColumn), EF.Property<DateTimeOffset?>(row, CompletedAtColumn),
                dbContext.Set<SurveyFeedbackExportArtifactReservation>().Where(item =>
                    item.TenantId == row.TenantId && item.RequesterId == row.RequesterId &&
                    item.ExportRequestId == row.Id && item.ClaimToken == EF.Property<Guid?>(row, CompletedClaimColumn))
                    .OrderBy(item => item.Format).Take(5).ToArray()))
            .SingleOrDefaultAsync(token);
    }

    private IQueryable<SurveyFeedbackExportRequest> Scoped(FeedbackExportExecutionKey key, bool lockForUpdate = false)
    {
        var requests = dbContext.Set<SurveyFeedbackExportRequest>();
        var source = lockForUpdate
            ? requests.FromSql($"""
                SELECT * FROM survey_feedback_export_requests
                WHERE "Id" = {key.ExportRequestId} AND "TenantId" = {key.TenantId} AND "RequesterId" = {key.RequesterId}
                FOR UPDATE
                """)
            : requests;
        return source.Where(row =>
            row.Id == key.ExportRequestId && row.TenantId == key.TenantId && row.RequesterId == key.RequesterId &&
            dbContext.Tenants.Any(tenant => tenant.Id == row.TenantId &&
                tenant.Status == TenantStatus.Active && tenant.DeletedAt == null));
    }

    private bool IsCurrentScope(FeedbackExportExecutionKey key) =>
        key.TenantId != Guid.Empty && key.RequesterId != Guid.Empty && key.ExportRequestId != Guid.Empty &&
        dbContext.ActiveTenantId == key.TenantId;

    private static SurveyFeedbackExportExecution? Restore(StoredCheckpoint row)
    {
        if (row.VersionNo is null && row.State is null && row.AttemptCount is null &&
            row.ClaimToken is null && row.ClaimExpiresAtUtc is null && row.LastTransitionAtUtc is null &&
            row.CompletedClaimToken is null && row.CompletedAtUtc is null)
            return null;

        if (row.State is not { } state || row.VersionNo is not { } version ||
            row.AttemptCount is not { } attempts || row.LastTransitionAtUtc is not { } transition)
            throw new FeedbackExportCheckpointInvalidException();

        SurveyFeedbackExportExecution? restored;
        if (row is { CompletedClaimToken: { } completedClaim, CompletedAtUtc: { } completedAt,
            ClaimToken: null, ClaimExpiresAtUtc: null } &&
            row.Reservations.All(item => item.ContentLength is > 0 and <= 2 * 1024 * 1024))
            restored = SurveyFeedbackExportExecution.RestoreCompleted(row.Request,
                (SurveyFeedbackExportExecutionState)state, version, attempts, completedClaim, completedAt,
                transition, row.Reservations.Select(item => item.ToManifest()).ToArray());
        else if (row.CompletedClaimToken is null && row.CompletedAtUtc is null)
            restored = SurveyFeedbackExportExecution.RestorePending(row.Request,
                (SurveyFeedbackExportExecutionState)state, version, attempts, row.ClaimToken, row.ClaimExpiresAtUtc, transition);
        else
            restored = null;
        return restored ?? throw new FeedbackExportCheckpointInvalidException();
    }

    // PostgreSQL timestamps have microsecond precision. Normalize both the clock
    // and lease before evaluating the transition, so the returned state agrees
    // with persisted cutoff boundaries.
    private DateTimeOffset CurrentTime()
    {
        var now = clock.UtcNow.ToUniversalTime();
        return new DateTimeOffset(now.Ticks - now.Ticks % 10, TimeSpan.Zero);
    }

    private static TimeSpan NormalizeLease(TimeSpan lease)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(lease, TimeSpan.FromTicks(10));
        return TimeSpan.FromTicks(lease.Ticks - lease.Ticks % 10);
    }

    private sealed record StoredCheckpoint(SurveyFeedbackExportRequest Request, int? State, long? VersionNo,
        int? AttemptCount, Guid? ClaimToken, DateTimeOffset? ClaimExpiresAtUtc, DateTimeOffset? LastTransitionAtUtc,
        Guid? CompletedClaimToken, DateTimeOffset? CompletedAtUtc, SurveyFeedbackExportArtifactReservation[] Reservations);
}

internal sealed class FeedbackExportCheckpointInvalidException()
    : InvalidOperationException("The stored export checkpoint is invalid.");
