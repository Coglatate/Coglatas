using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Microsoft.EntityFrameworkCore;
using static Coglatas.Infrastructure.Persistence.Configurations.FeedbackExportExecutionColumns;

namespace Coglatas.Infrastructure.Persistence.SurveyFeedback;

/// <summary>
/// Bounded inactive polling within an explicit active tenant/requester scope.
/// Selection never enrolls legacy synchronous exports and does not authorize
/// execution or replace compare-and-set claim acquisition.
/// </summary>
public sealed class EfFeedbackExportPendingWork(AppDbContext dbContext, IClock clock)
    : IFeedbackExportPendingWork, IFeedbackExportPendingWorkPages
{
    public async Task<IReadOnlyList<FeedbackExportExecutionKey>> ListAsync(Guid tenantId, Guid requesterId,
        int maximumAttempts, int limit, CancellationToken token)
    {
        var page = await ListPageAsync(tenantId, requesterId, maximumAttempts, null, limit, token);
        return page.Select(item => item.Key).ToArray();
    }

    public async Task<IReadOnlyList<FeedbackExportPendingWorkPosition>> ListPageAsync(Guid tenantId, Guid requesterId,
        int maximumAttempts, FeedbackExportPendingWorkPosition? after, int limit, CancellationToken token)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(maximumAttempts, 1);
        ArgumentOutOfRangeException.ThrowIfLessThan(limit, 1);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(limit, 100);
        token.ThrowIfCancellationRequested();
        if (tenantId == Guid.Empty || requesterId == Guid.Empty || dbContext.ActiveTenantId != tenantId)
            return [];

        if (after is { } cursor &&
            (cursor.Key is not { } key || key.TenantId != tenantId || key.RequesterId != requesterId ||
                key.ExportRequestId == Guid.Empty || cursor.MaximumAttempts != maximumAttempts ||
                cursor.ExpiresAtUtc == default || cursor.ExpiresAtUtc.Offset != TimeSpan.Zero ||
                cursor.ExpiresAtUtc.Ticks % 10 != 0))
            throw new ArgumentException("The pending-work continuation must match the requested scope and retry policy.", nameof(after));

        var now = clock.UtcNow.ToUniversalTime();
        now = new DateTimeOffset(now.Ticks - now.Ticks % 10, TimeSpan.Zero);
        var query = dbContext.Set<SurveyFeedbackExportRequest>().AsNoTracking().Where(row =>
                row.TenantId == tenantId && row.RequesterId == requesterId && row.ExpiresAtUtc > now &&
                dbContext.Tenants.Any(tenant => tenant.Id == row.TenantId &&
                    tenant.Status == TenantStatus.Active && tenant.DeletedAt == null) &&
                EF.Property<long?>(row, VersionColumn) > 0 &&
                EF.Property<int?>(row, AttemptColumn) >= 0 &&
                EF.Property<int?>(row, AttemptColumn) < maximumAttempts &&
                EF.Property<DateTimeOffset?>(row, TransitionColumn) <= now &&
                (EF.Property<int?>(row, StateColumn) == (int)SurveyFeedbackExportExecutionState.Queued ||
                 (EF.Property<int?>(row, StateColumn) == (int)SurveyFeedbackExportExecutionState.Building &&
                    EF.Property<DateTimeOffset?>(row, LeaseColumn) <= now)));

        // The position is independent of whether that request still exists in
        // the eligible set. A cancelled or expired prior candidate cannot
        // prevent traversal of later work. Revisit new earlier work next sweep.
        if (after is { } position)
        {
            var expiry = position.ExpiresAtUtc;
            var requestId = position.Key.ExportRequestId;
            query = query.Where(row => row.ExpiresAtUtc > expiry ||
                (row.ExpiresAtUtc == expiry && row.Id.CompareTo(requestId) > 0));
        }

        var rows = await query.OrderBy(row => row.ExpiresAtUtc).ThenBy(row => row.Id)
            .Take(limit).Select(row => new { row.TenantId, row.RequesterId, row.Id, row.ExpiresAtUtc })
            .ToArrayAsync(token);
        return rows.Select(row => new FeedbackExportPendingWorkPosition(
            new FeedbackExportExecutionKey(row.TenantId, row.RequesterId, row.Id),
            row.ExpiresAtUtc, maximumAttempts)).ToArray();
    }
}
