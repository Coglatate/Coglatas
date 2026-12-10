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
public sealed class EfFeedbackExportPendingWork(AppDbContext dbContext, IClock clock) : IFeedbackExportPendingWork
{
    public async Task<IReadOnlyList<FeedbackExportExecutionKey>> ListAsync(Guid tenantId, Guid requesterId,
        int maximumAttempts, int limit, CancellationToken token)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(maximumAttempts, 1);
        ArgumentOutOfRangeException.ThrowIfLessThan(limit, 1);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(limit, 100);
        token.ThrowIfCancellationRequested();
        if (tenantId == Guid.Empty || requesterId == Guid.Empty || dbContext.ActiveTenantId != tenantId)
            return [];

        var now = clock.UtcNow.ToUniversalTime();
        now = new DateTimeOffset(now.Ticks - now.Ticks % 10, TimeSpan.Zero);
        return await dbContext.Set<SurveyFeedbackExportRequest>().AsNoTracking().Where(row =>
                row.TenantId == tenantId && row.RequesterId == requesterId && row.ExpiresAtUtc > now &&
                dbContext.Tenants.Any(tenant => tenant.Id == row.TenantId &&
                    tenant.Status == TenantStatus.Active && tenant.DeletedAt == null) &&
                EF.Property<long?>(row, VersionColumn) > 0 &&
                EF.Property<int?>(row, AttemptColumn) >= 0 &&
                EF.Property<int?>(row, AttemptColumn) < maximumAttempts &&
                EF.Property<DateTimeOffset?>(row, TransitionColumn) <= now &&
                (EF.Property<int?>(row, StateColumn) == (int)SurveyFeedbackExportExecutionState.Queued ||
                 (EF.Property<int?>(row, StateColumn) == (int)SurveyFeedbackExportExecutionState.Building &&
                    EF.Property<DateTimeOffset?>(row, LeaseColumn) <= now)))
            .OrderBy(row => row.ExpiresAtUtc).ThenBy(row => row.Id)
            .Take(limit).Select(row => new FeedbackExportExecutionKey(row.TenantId, row.RequesterId, row.Id))
            .ToArrayAsync(token);
    }
}
