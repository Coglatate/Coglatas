using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Microsoft.EntityFrameworkCore;
using static Coglatas.Infrastructure.Persistence.Configurations.FeedbackExportExecutionColumns;

namespace Coglatas.Infrastructure.Persistence.SurveyFeedback;

/// <summary>
/// Discovers distinct reserved claims in a bounded page without locking, mutating
/// the checkpoint, or touching storage. Lease or request expiry alone never
/// retires a current claim or the completed claim of a Ready execution.
/// </summary>
public sealed class EfFeedbackExportRetiredClaims(AppDbContext dbContext) : IFeedbackExportRetiredClaims
{
    public async Task<IReadOnlyList<FeedbackExportRetiredClaim>> ListAsync(Guid tenantId, Guid requesterId,
        FeedbackExportRetiredClaim? after, int limit, CancellationToken cancellationToken)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(limit, 1);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(limit, 100);
        cancellationToken.ThrowIfCancellationRequested();
        if (tenantId == Guid.Empty || requesterId == Guid.Empty || dbContext.ActiveTenantId != tenantId)
            return [];

        if (after is { } cursor && (cursor.Key.TenantId != tenantId || cursor.Key.RequesterId != requesterId ||
            cursor.Key.ExportRequestId == Guid.Empty || cursor.ClaimToken == Guid.Empty))
            throw new ArgumentException("The cleanup continuation must belong to the requested scope.", nameof(after));

        const int ready = (int)SurveyFeedbackExportExecutionState.Ready;
        var candidates = (from reservation in dbContext.Set<SurveyFeedbackExportArtifactReservation>().AsNoTracking()
                          join request in dbContext.Set<SurveyFeedbackExportRequest>().AsNoTracking()
                              on new { Id = reservation.ExportRequestId, reservation.TenantId, reservation.RequesterId }
                              equals new { request.Id, request.TenantId, request.RequesterId }
                          let state = EF.Property<int?>(request, StateColumn)
                          let current = EF.Property<Guid?>(request, ClaimColumn)
                          let completed = EF.Property<Guid?>(request, CompletedClaimColumn)
                          where request.TenantId == tenantId && request.RequesterId == requesterId &&
                              dbContext.Tenants.Any(tenant => tenant.Id == tenantId &&
                                  tenant.Status == TenantStatus.Active && tenant.DeletedAt == null) &&
                              EF.Property<long?>(request, VersionColumn) > 0 &&
                              state >= (int)SurveyFeedbackExportExecutionState.Queued &&
                              state <= (int)SurveyFeedbackExportExecutionState.Expired &&
                              (current == null || current != reservation.ClaimToken) &&
                              (state != ready || (completed != null && completed != reservation.ClaimToken))
                          select new { reservation.ExportRequestId, reservation.ClaimToken }).Distinct();

        if (after is { } position)
        {
            var requestId = position.Key.ExportRequestId;
            var claimToken = position.ClaimToken;
            candidates = candidates.Where(row => row.ExportRequestId.CompareTo(requestId) > 0 ||
                (row.ExportRequestId == requestId && row.ClaimToken.CompareTo(claimToken) > 0));
        }

        var rows = await candidates.OrderBy(row => row.ExportRequestId).ThenBy(row => row.ClaimToken)
            .Take(limit).ToArrayAsync(cancellationToken);
        return rows.Select(row => new FeedbackExportRetiredClaim(
            new FeedbackExportExecutionKey(tenantId, requesterId, row.ExportRequestId), row.ClaimToken)).ToArray();
    }
}
