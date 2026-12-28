using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Microsoft.EntityFrameworkCore;
using static Coglatas.Infrastructure.Persistence.Configurations.FeedbackExportExecutionColumns;

namespace Coglatas.Infrastructure.Persistence.SurveyFeedback;

/// <summary>
/// Inactive aggregate read for a single maintenance scope. It samples time
/// once and evaluates all buckets in one PostgreSQL statement without taking
/// execution locks or changing checkpoint state.
/// </summary>
public sealed class EfFeedbackExportQueueHealth(AppDbContext dbContext, IClock clock)
    : IFeedbackExportQueueHealth
{
    public async Task<FeedbackExportQueueHealth> ReadAsync(Guid tenantId, Guid requesterId,
        int maximumAttempts, CancellationToken cancellationToken)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(maximumAttempts, 1);
        cancellationToken.ThrowIfCancellationRequested();
        if (tenantId == Guid.Empty || requesterId == Guid.Empty || dbContext.ActiveTenantId != tenantId)
            return default;

        var now = clock.UtcNow.ToUniversalTime();
        now = new DateTimeOffset(now.Ticks - now.Ticks % 10, TimeSpan.Zero);
        const int queued = (int)SurveyFeedbackExportExecutionState.Queued;
        const int building = (int)SurveyFeedbackExportExecutionState.Building;
        const int ready = (int)SurveyFeedbackExportExecutionState.Ready;
        const int failed = (int)SurveyFeedbackExportExecutionState.Failed;
        const int expired = (int)SurveyFeedbackExportExecutionState.Expired;

        var scoped = dbContext.Set<SurveyFeedbackExportRequest>().AsNoTracking()
            .Where(row => row.TenantId == tenantId && row.RequesterId == requesterId &&
                EF.Property<long?>(row, VersionColumn) > 0 &&
                EF.Property<int?>(row, StateColumn) >= queued &&
                EF.Property<int?>(row, StateColumn) <= expired &&
                dbContext.Tenants.Any(tenant => tenant.Id == tenantId &&
                    tenant.Status == TenantStatus.Active && tenant.DeletedAt == null))
            .Select(row => new
            {
                row.ExpiresAtUtc,
                State = EF.Property<int?>(row, StateColumn),
                Attempts = EF.Property<int?>(row, AttemptColumn),
                Lease = EF.Property<DateTimeOffset?>(row, LeaseColumn),
                Transition = EF.Property<DateTimeOffset?>(row, TransitionColumn)
            });

        // For nonterminal checkpoints, defer a future transition first, then
        // prioritize request expiry over retry exhaustion. A live lease is not
        // an exhausted retry even if its attempt is the last allowed one.
        return await scoped.GroupBy(_ => 1).Select(group => new FeedbackExportQueueHealth(
                group.LongCount(),
                group.LongCount(row => row.State == queued && row.Transition <= now &&
                    row.ExpiresAtUtc > now && row.Attempts < maximumAttempts),
                group.LongCount(row => row.State == building && row.Transition <= now &&
                    row.ExpiresAtUtc > now && row.Lease <= now && row.Attempts < maximumAttempts),
                group.LongCount(row => row.State == building && row.Transition <= now &&
                    row.ExpiresAtUtc > now && row.Lease > now),
                group.LongCount(row => row.State == ready && row.Transition <= now && row.ExpiresAtUtc > now),
                group.LongCount(row => row.State <= ready && row.Transition <= now && row.ExpiresAtUtc <= now),
                group.LongCount(row => row.Transition <= now && row.ExpiresAtUtc > now &&
                    row.Attempts >= maximumAttempts &&
                    (row.State == queued || (row.State == building && row.Lease <= now))),
                group.LongCount(row => row.State <= ready && row.Transition > now),
                group.LongCount(row => row.State >= failed)))
            .SingleOrDefaultAsync(cancellationToken);
    }
}
