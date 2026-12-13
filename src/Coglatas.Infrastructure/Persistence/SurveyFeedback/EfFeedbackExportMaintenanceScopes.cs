using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Microsoft.EntityFrameworkCore;
using static Coglatas.Infrastructure.Persistence.Configurations.FeedbackExportExecutionColumns;

namespace Coglatas.Infrastructure.Persistence.SurveyFeedback;

/// <summary>
/// Discover internal requester scopes from durable checkpoint and reservation
/// metadata only. One tenant-bound, bounded query; no global enumeration,
/// source authorization, session construction, or storage operations.
/// </summary>
public sealed class EfFeedbackExportMaintenanceScopes(AppDbContext dbContext, IClock clock)
    : IFeedbackExportMaintenanceScopes
{
    public async Task<IReadOnlyList<FeedbackExportMaintenanceScopePosition>> ListPageAsync(Guid tenantId,
        int maximumAttempts, FeedbackExportMaintenanceScopePosition? after, int limit,
        CancellationToken cancellationToken)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(maximumAttempts, 1);
        ArgumentOutOfRangeException.ThrowIfLessThan(limit, 1);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(limit, 100);
        cancellationToken.ThrowIfCancellationRequested();
        if (tenantId == Guid.Empty || dbContext.ActiveTenantId != tenantId)
            return [];

        if (after is { } cursor && (cursor.TenantId != tenantId ||
            cursor.RequesterId == Guid.Empty || cursor.MaximumAttempts != maximumAttempts))
            throw new ArgumentException("The maintenance continuation must match the tenant and retry policy.", nameof(after));

        var now = clock.UtcNow.ToUniversalTime();
        now = new DateTimeOffset(now.Ticks - now.Ticks % 10, TimeSpan.Zero);
        const int queued = (int)SurveyFeedbackExportExecutionState.Queued;
        const int building = (int)SurveyFeedbackExportExecutionState.Building;
        const int ready = (int)SurveyFeedbackExportExecutionState.Ready;
        const int expired = (int)SurveyFeedbackExportExecutionState.Expired;

        var scoped = dbContext.Set<SurveyFeedbackExportRequest>().AsNoTracking()
            .Where(row => row.TenantId == tenantId && row.RequesterId != Guid.Empty &&
                EF.Property<long?>(row, VersionColumn) > 0 &&
                EF.Property<int?>(row, StateColumn) >= queued &&
                EF.Property<int?>(row, StateColumn) <= expired &&
                dbContext.Tenants.Any(tenant => tenant.Id == tenantId &&
                    tenant.Status == TenantStatus.Active && tenant.DeletedAt == null))
            .Select(row => new
            {
                row.Id,
                row.TenantId,
                row.RequesterId,
                row.ExpiresAtUtc,
                State = EF.Property<int?>(row, StateColumn),
                Attempts = EF.Property<int?>(row, AttemptColumn),
                Lease = EF.Property<DateTimeOffset?>(row, LeaseColumn),
                Transition = EF.Property<DateTimeOffset?>(row, TransitionColumn),
                Claim = EF.Property<Guid?>(row, ClaimColumn),
                Completed = EF.Property<Guid?>(row, CompletedClaimColumn)
            });

        // Match the reconciliation and retired-claim selection boundaries.
        // An expired lease alone never authorizes cleanup, and a Ready
        // execution's completed claim remains protected until terminalized.
        var candidates = scoped.Where(row =>
                (row.Transition <= now &&
                    ((row.ExpiresAtUtc <= now && (row.State == queued || row.State == building || row.State == ready)) ||
                     (row.Attempts >= maximumAttempts &&
                        (row.State == queued || (row.State == building && row.Lease <= now))))) ||
                dbContext.Set<SurveyFeedbackExportArtifactReservation>().Any(reservation =>
                    reservation.TenantId == row.TenantId && reservation.RequesterId == row.RequesterId &&
                    reservation.ExportRequestId == row.Id &&
                    (row.Claim == null || row.Claim != reservation.ClaimToken) &&
                    (row.State != ready || (row.Completed != null && row.Completed != reservation.ClaimToken))));

        if (after is { } position)
        {
            var requesterId = position.RequesterId;
            candidates = candidates.Where(row => row.RequesterId.CompareTo(requesterId) > 0);
        }

        // Distinct before Take: multiple requests or reservations for one
        // requester cannot consume the page and starve later scopes.
        var requesters = await candidates.Select(row => row.RequesterId).Distinct()
            .OrderBy(id => id).Take(limit).ToArrayAsync(cancellationToken);
        return requesters.Select(id => new FeedbackExportMaintenanceScopePosition(
            tenantId, id, maximumAttempts)).ToArray();
    }
}
