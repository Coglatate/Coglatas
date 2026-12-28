using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Microsoft.EntityFrameworkCore;
using static Coglatas.Infrastructure.Persistence.Configurations.FeedbackExportExecutionColumns;

namespace Coglatas.Infrastructure.Persistence.SurveyFeedback;

/// <summary>
/// Inactive reservation ledger. A version fence on the existing request and
/// four immutable reservation rows commit together. No bytes are written here.
/// A failed or uncertain commit is reconciled by reading the same claim's rows.
/// No worker or HTTP endpoint is registered by this component.
/// </summary>
public sealed class EfFeedbackExportReservationStore(AppDbContext dbContext, IClock clock)
    : IFeedbackExportReservationStore
{
    public async Task<FeedbackExportReservationReceipt?> TryReserveAsync(
        FeedbackExportExecutionKey key, long expectedVersion, Guid claimToken,
        IReadOnlyList<SurveyFeedbackExportArtifactManifest?> manifests, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        if (!IsCurrentScope(key) || claimToken == Guid.Empty || expectedVersion < 1)
            return null;

        // Own the transaction and do not flush unrelated tracked changes.
        if (dbContext.Database.CurrentTransaction is not null || dbContext.ChangeTracker.HasChanges())
            throw new InvalidOperationException("Artifact reservation requires an isolated unit of work.");

        await using var transaction = await dbContext.Database.BeginTransactionAsync(token);
        var execution = await new EfFeedbackExportExecutionStore(dbContext, clock).ReadAsync(key, token);
        if (execution is null || execution.VersionNo != expectedVersion)
            return null;

        var now = CurrentTime();
        var reserved = SurveyFeedbackExportArtifactReservation.TryReserve(execution, claimToken, now, manifests);
        if (reserved is null || reserved.Any(row => row.ContentLength > 2 * 1024 * 1024))
            return null;

        // Never replace a claim's existing identity. Reconcile a replay through
        // ReadAsync, then compare the returned manifests before any storage write.
        if (await ScopedRows(key, claimToken).AnyAsync(token))
            return null;

        var nextVersion = checked(expectedVersion + 1);
        var affected = await ScopedRequest(key).Where(row =>
                EF.Property<long?>(row, VersionColumn) == expectedVersion &&
                EF.Property<int?>(row, StateColumn) == (int)SurveyFeedbackExportExecutionState.Building &&
                EF.Property<Guid?>(row, ClaimColumn) == claimToken &&
                EF.Property<DateTimeOffset?>(row, LeaseColumn) > now &&
                row.ExpiresAtUtc > now && row.SourceDigest == execution.SourceDigest)
            .ExecuteUpdateAsync(setters => setters
                .SetProperty(row => EF.Property<long?>(row, VersionColumn), nextVersion), token);

        // The update holds the request row's write lock until commit. Recheck
        // the lease after waiting for a competing writer; expiry rolls back
        // the version fence together with all reservations.
        if (affected != 1 || !execution.OwnsClaim(claimToken, CurrentTime()))
            return null;

        try
        {
            dbContext.AddRange(reserved);
            await dbContext.SaveChangesAsync(token);
            if (!execution.OwnsClaim(claimToken, CurrentTime()))
                return null;

            await transaction.CommitAsync(token);
            return new FeedbackExportReservationReceipt(nextVersion,
                Array.AsReadOnly(reserved.OrderBy(row => row.Format).Select(row => row.ToManifest()).ToArray()));
        }
        finally
        {
            // The caller can reconcile unknown commit outcomes on a fresh
            // context; do not leave tracked additions for accidental retry.
            foreach (var row in reserved)
                dbContext.Entry(row).State = EntityState.Detached;
        }
    }

    public Task<IReadOnlyList<SurveyFeedbackExportArtifactManifest>> ReadAsync(
        FeedbackExportExecutionKey key, Guid claimToken, CancellationToken token) =>
        ReadAsync(key, claimToken, lockForShare: false, token);

    internal Task<IReadOnlyList<SurveyFeedbackExportArtifactManifest>> ReadForShareAsync(
        FeedbackExportExecutionKey key, Guid claimToken, CancellationToken token)
    {
        if (dbContext.Database.CurrentTransaction is null)
            throw new InvalidOperationException("An export reservation lock requires a transaction.");

        return ReadAsync(key, claimToken, lockForShare: true, token);
    }

    private async Task<IReadOnlyList<SurveyFeedbackExportArtifactManifest>> ReadAsync(
        FeedbackExportExecutionKey key, Guid claimToken, bool lockForShare, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        if (!IsCurrentScope(key) || claimToken == Guid.Empty)
            return [];

        var sourceDigest = await ScopedRequest(key).Select(row => row.SourceDigest).SingleOrDefaultAsync(token);
        if (sourceDigest is null)
            return [];

        var rows = await ScopedRows(key, claimToken, lockForShare).AsNoTracking()
            .OrderBy(row => row.Format).Take(5).ToArrayAsync(token);
        if (rows.Length == 0)
            return [];

        if (rows.Length != 4 || rows.Select(row => row.Format).Distinct().Count() != 4 ||
            rows.Any(row => !Enum.IsDefined(row.Format) || row.Id == Guid.Empty ||
                row.ContentLength is <= 0 or > 2 * 1024 * 1024 ||
                !IsSha256(row.ContentSha256) || !string.Equals(row.SourceDigest, sourceDigest, StringComparison.Ordinal)))
            throw new InvalidOperationException("The stored artifact reservation is incomplete or invalid.");

        return Array.AsReadOnly(rows.Select(row => row.ToManifest()).ToArray());
    }

    private IQueryable<SurveyFeedbackExportRequest> ScopedRequest(FeedbackExportExecutionKey key) =>
        dbContext.Set<SurveyFeedbackExportRequest>().Where(row =>
            row.Id == key.ExportRequestId && row.TenantId == key.TenantId && row.RequesterId == key.RequesterId &&
            dbContext.Tenants.Any(tenant => tenant.Id == row.TenantId &&
                tenant.Status == TenantStatus.Active && tenant.DeletedAt == null));

    private IQueryable<SurveyFeedbackExportArtifactReservation> ScopedRows(
        FeedbackExportExecutionKey key, Guid claimToken, bool lockForShare = false)
    {
        var reservations = dbContext.Set<SurveyFeedbackExportArtifactReservation>();
        var source = lockForShare
            ? reservations.FromSql($"""
                SELECT * FROM survey_feedback_export_artifact_reservations
                WHERE "TenantId" = {key.TenantId} AND "RequesterId" = {key.RequesterId}
                    AND "ExportRequestId" = {key.ExportRequestId} AND "ClaimToken" = {claimToken}
                FOR SHARE
                """)
            : reservations;
        return source.Where(row =>
            row.TenantId == key.TenantId && row.RequesterId == key.RequesterId &&
            row.ExportRequestId == key.ExportRequestId && row.ClaimToken == claimToken &&
            ScopedRequest(key).Any());
    }

    private bool IsCurrentScope(FeedbackExportExecutionKey key) =>
        key.TenantId != Guid.Empty && key.RequesterId != Guid.Empty && key.ExportRequestId != Guid.Empty &&
        dbContext.ActiveTenantId == key.TenantId;

    private DateTimeOffset CurrentTime()
    {
        var now = clock.UtcNow.ToUniversalTime();
        return new DateTimeOffset(now.Ticks - now.Ticks % 10, TimeSpan.Zero);
    }

    private static bool IsSha256(string value) => value is { Length: 64 } && value.All(Uri.IsHexDigit);
}
