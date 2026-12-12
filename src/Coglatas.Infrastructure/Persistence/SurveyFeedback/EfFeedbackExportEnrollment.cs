using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.SurveyFeedback;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Microsoft.EntityFrameworkCore;
using static Coglatas.Infrastructure.Persistence.Configurations.FeedbackExportExecutionColumns;

namespace Coglatas.Infrastructure.Persistence.SurveyFeedback;

/// <summary>Initializes the execution discriminator in the new request's INSERT.</summary>
public sealed class EfFeedbackExportEnrollment(AppDbContext dbContext, IClock clock, IAuditLogger audit)
    : IFeedbackExportEnrollment
{
    public async Task StageAsync(SurveyFeedbackExportRequest request, PresentationFeedbackScope scope, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        if (!dbContext.Database.IsNpgsql() || dbContext.Database.CurrentTransaction is null ||
            dbContext.ActiveTenantId != request.TenantId || scope.TenantId != request.TenantId ||
            scope.Id != request.PresentationId || scope.ResultsStopped)
            throw new InvalidOperationException("The durable export requires its authorized create transaction.");

        var execution = SurveyFeedbackExportExecution.Queue(request, clock.UtcNow);
        var entry = dbContext.Set<SurveyFeedbackExportRequest>().Add(request);
        entry.Property<int?>(StateColumn).CurrentValue = (int)execution.State;
        entry.Property<long?>(VersionColumn).CurrentValue = execution.VersionNo;
        entry.Property<int?>(AttemptColumn).CurrentValue = execution.AttemptCount;
        entry.Property<DateTimeOffset?>(TransitionColumn).CurrentValue = execution.LastTransitionAtUtc;

        const string action = IFeedbackExportEnrollment.AuditAction;
        await audit.LogAsync(new AuditLogEntry(request.RequesterId, action, "SurveyFeedbackCsv", request.Id,
            WorkspaceId: scope.WorkspaceId, ProjectId: scope.ProjectId, TenantId: request.TenantId), token);
        if (dbContext.ChangeTracker.Entries<AuditLog>().Count(item => item.State == EntityState.Added &&
            item.Entity.TenantId == request.TenantId && item.Entity.ActorUserId == request.RequesterId &&
            item.Entity.Action == action && item.Entity.EntityId == request.Id &&
            item.Entity.WorkspaceId == scope.WorkspaceId && item.Entity.ProjectId == scope.ProjectId) != 1)
            throw new InvalidOperationException("Expected one required durable export enrollment audit.");
    }
}
