using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Microsoft.EntityFrameworkCore;
using static Coglatas.Infrastructure.Persistence.Configurations.FeedbackExportExecutionColumns;

namespace Coglatas.Infrastructure.Persistence.SurveyFeedback;

public sealed class EfFeedbackExportWorkReconciliation(AppDbContext dbContext, IClock clock)
    : IFeedbackExportWorkReconciliation
{
    public async Task<FeedbackExportReconciliationResult> ReconcileAsync(Guid tenantId, Guid requesterId,
        int maximumAttempts, int limit, CancellationToken cancellationToken)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(maximumAttempts, 1);
        ArgumentOutOfRangeException.ThrowIfLessThan(limit, 1);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(limit, 100);
        cancellationToken.ThrowIfCancellationRequested();
        if (tenantId == Guid.Empty || requesterId == Guid.Empty || dbContext.ActiveTenantId != tenantId)
            return default;
        if (dbContext.Database.CurrentTransaction is not null)
            throw new InvalidOperationException("Export reconciliation requires an isolated unit of work.");

        var now = clock.UtcNow.ToUniversalTime();
        now = new DateTimeOffset(now.Ticks - now.Ticks % 10, TimeSpan.Zero);
        var scoped = dbContext.Set<SurveyFeedbackExportRequest>().AsNoTracking()
            .Where(row => row.TenantId == tenantId && row.RequesterId == requesterId &&
                EF.Property<long?>(row, VersionColumn) > 0 &&
                EF.Property<DateTimeOffset?>(row, TransitionColumn) <= now &&
                dbContext.Tenants.Any(tenant => tenant.Id == tenantId &&
                    tenant.Status == TenantStatus.Active && tenant.DeletedAt == null))
            .Select(row => new
            {
                row.Id,
                row.ExpiresAtUtc,
                State = EF.Property<int?>(row, StateColumn),
                Version = EF.Property<long?>(row, VersionColumn),
                Attempts = EF.Property<int?>(row, AttemptColumn),
                Lease = EF.Property<DateTimeOffset?>(row, LeaseColumn)
            });

        const int queued = (int)SurveyFeedbackExportExecutionState.Queued;
        const int building = (int)SurveyFeedbackExportExecutionState.Building;
        const int ready = (int)SurveyFeedbackExportExecutionState.Ready;
        var candidates = await scoped.Where(row =>
                (row.ExpiresAtUtc <= now && (row.State == queued || row.State == building || row.State == ready)) ||
                (row.Attempts >= maximumAttempts &&
                    (row.State == queued || (row.State == building && row.Lease <= now))))
            .OrderBy(row => row.ExpiresAtUtc).ThenBy(row => row.Id)
            .Take(limit).Select(row => new { row.Id, Version = row.Version!.Value })
            .ToArrayAsync(cancellationToken);

        var store = new EfFeedbackExportExecutionStore(dbContext, clock);
        var expired = 0;
        var exhausted = 0;
        foreach (var candidate in candidates)
        {
            var key = new FeedbackExportExecutionKey(tenantId, requesterId, candidate.Id);
            // Re-evaluate under the request lock with a fresh timestamp. Each
            // confirmed commit remains recoverable if a later item is interrupted.
            var transition = await store.TryReconcileAsync(key, candidate.Version, maximumAttempts, cancellationToken);
            if (transition?.State == SurveyFeedbackExportExecutionState.Expired)
                expired++;
            if (transition?.State == SurveyFeedbackExportExecutionState.Failed)
                exhausted++;
        }

        return new(candidates.Length, expired, exhausted);
    }
}
