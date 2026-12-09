using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Microsoft.EntityFrameworkCore;
using static Coglatas.Infrastructure.Persistence.Configurations.FeedbackExportExecutionColumns;

namespace Coglatas.Infrastructure.Persistence.SurveyFeedback;

/// <summary>
/// Stores execution checkpoints on the existing immutable request. Ready is
/// established by the separate verified completion transaction, not by this
/// store. Each ordinary mutation is version-conditioned. No worker or HTTP
/// endpoint is registered.
/// </summary>
public sealed class EfFeedbackExportExecutionStore(AppDbContext dbContext, IClock clock)
    : IFeedbackExportExecutionStore
{
    public async Task<SurveyFeedbackExportExecution?> ReadAsync(FeedbackExportExecutionKey key, CancellationToken token)
    {
        var row = await LoadAsync(key, token);
        return row is null ? null : await RestoreAsync(key, row, token);
    }

    public async Task<SurveyFeedbackExportExecution?> TryQueueAsync(
        FeedbackExportExecutionKey key, CancellationToken token)
    {
        var row = await LoadAsync(key, token);
        var now = CurrentTime();
        if (row is null || row.VersionNo is not null || row.Request.ExpiresAtUtc <= now)
            return null;

        return await PersistAsync(key, null, SurveyFeedbackExportExecution.Queue(row.Request, now), token);
    }

    public Task<SurveyFeedbackExportExecution?> TryClaimAsync(FeedbackExportExecutionKey key, long expectedVersion,
        TimeSpan lease, CancellationToken token) =>
        AdvanceAsync(key, expectedVersion, (state, now) => state.TryClaim(now, NormalizeLease(lease)), token);

    public Task<SurveyFeedbackExportExecution?> TryRenewAsync(FeedbackExportExecutionKey key, long expectedVersion,
        Guid claimToken, TimeSpan lease, CancellationToken token) =>
        AdvanceAsync(key, expectedVersion, (state, now) => state.TryRenewClaim(claimToken, now, NormalizeLease(lease)), token);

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

    private async Task<SurveyFeedbackExportExecution?> AdvanceAsync(FeedbackExportExecutionKey key,
        long expectedVersion, Func<SurveyFeedbackExportExecution, DateTimeOffset, SurveyFeedbackExportExecution?> transition,
        CancellationToken token)
    {
        var current = await ReadAsync(key, token);
        if (current is null || current.VersionNo != expectedVersion)
            return null;

        var next = transition(current, CurrentTime());
        return next is null ? null : await PersistAsync(key, expectedVersion, next, token);
    }

    private async Task<SurveyFeedbackExportExecution?> PersistAsync(FeedbackExportExecutionKey key,
        long? expectedVersion, SurveyFeedbackExportExecution next, CancellationToken token)
    {
        if (!IsCurrentScope(key) || next.State == SurveyFeedbackExportExecutionState.Ready ||
            next.VersionNo != checked((expectedVersion ?? 0) + 1))
            return null;

        var affected = await Scoped(key).Where(row =>
                EF.Property<long?>(row, VersionColumn) == expectedVersion &&
                EF.Property<Guid?>(row, CompletedColumn) == next.CompletedClaimToken &&
                row.PresentationId == next.PresentationId && row.Mode == next.Mode &&
                row.SourceDigest == next.SourceDigest && row.ExpiresAtUtc == next.ExpiresAtUtc)
            .ExecuteUpdateAsync(setters => setters
                .SetProperty(row => EF.Property<int?>(row, StateColumn), (int?)next.State)
                .SetProperty(row => EF.Property<long?>(row, VersionColumn), next.VersionNo)
                .SetProperty(row => EF.Property<int?>(row, AttemptColumn), next.AttemptCount)
                .SetProperty(row => EF.Property<Guid?>(row, ClaimColumn), next.ClaimToken)
                .SetProperty(row => EF.Property<DateTimeOffset?>(row, LeaseColumn), next.ClaimExpiresAtUtc)
                .SetProperty(row => EF.Property<DateTimeOffset?>(row, TransitionColumn), next.LastTransitionAtUtc),
                token);
        return affected == 1 ? next : null;
    }

    private async Task<StoredCheckpoint?> LoadAsync(FeedbackExportExecutionKey key, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        if (!IsCurrentScope(key))
            return null;

        return await Scoped(key).AsNoTracking().Select(row => new StoredCheckpoint(row,
                EF.Property<int?>(row, StateColumn), EF.Property<long?>(row, VersionColumn),
                EF.Property<int?>(row, AttemptColumn), EF.Property<Guid?>(row, ClaimColumn),
                EF.Property<DateTimeOffset?>(row, LeaseColumn), EF.Property<DateTimeOffset?>(row, TransitionColumn),
                EF.Property<Guid?>(row, CompletedColumn)))
            .SingleOrDefaultAsync(token);
    }

    internal IQueryable<SurveyFeedbackExportRequest> Scoped(FeedbackExportExecutionKey key) =>
        dbContext.Set<SurveyFeedbackExportRequest>().Where(row =>
            row.Id == key.ExportRequestId && row.TenantId == key.TenantId && row.RequesterId == key.RequesterId &&
            dbContext.Tenants.Any(tenant => tenant.Id == row.TenantId &&
                tenant.Status == TenantStatus.Active && tenant.DeletedAt == null));

    internal bool IsCurrentScope(FeedbackExportExecutionKey key) =>
        key.TenantId != Guid.Empty && key.RequesterId != Guid.Empty && key.ExportRequestId != Guid.Empty &&
        dbContext.ActiveTenantId == key.TenantId;

    private async Task<SurveyFeedbackExportExecution?> RestoreAsync(FeedbackExportExecutionKey key,
        StoredCheckpoint row, CancellationToken token)
    {
        if (row.VersionNo is null && row.State is null && row.AttemptCount is null &&
            row.ClaimToken is null && row.ClaimExpiresAtUtc is null && row.LastTransitionAtUtc is null &&
            row.CompletedClaimToken is null)
            return null;

        if (row.State is not { } state || row.VersionNo is not { } version ||
            row.AttemptCount is not { } attempts || row.LastTransitionAtUtc is not { } transition)
            throw new InvalidOperationException("The stored export checkpoint is invalid.");

        if (row.CompletedClaimToken is { } completed)
        {
            if (row.ClaimToken is not null || row.ClaimExpiresAtUtc is not null)
                throw new InvalidOperationException("The stored completed export checkpoint is invalid.");

            var manifest = await new EfFeedbackExportReservationStore(dbContext, clock).ReadAsync(key, completed, token);
            return SurveyFeedbackExportExecution.RestoreCompleted(row.Request,
                (SurveyFeedbackExportExecutionState)state, version, attempts, completed, transition, manifest)
                ?? throw new InvalidOperationException("The stored completed export checkpoint is invalid.");
        }

        return SurveyFeedbackExportExecution.RestorePending(row.Request,
            (SurveyFeedbackExportExecutionState)state, version, attempts, row.ClaimToken, row.ClaimExpiresAtUtc, transition)
            ?? throw new InvalidOperationException("The stored export checkpoint is invalid.");
    }

    // PostgreSQL timestamps have microsecond precision. Normalize both the clock
    // and lease before evaluating the transition, so the returned state agrees
    // with persisted cutoff boundaries.
    internal DateTimeOffset CurrentTime()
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
        Guid? CompletedClaimToken);
}
