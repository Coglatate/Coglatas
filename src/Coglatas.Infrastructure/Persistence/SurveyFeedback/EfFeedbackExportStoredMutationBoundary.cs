using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Infrastructure.Persistence.SurveyFeedback;

public sealed class EfFeedbackExportStoredMutationBoundary(
    AppDbContext dbContext, IClock clock, ICurrentUser currentUser, IAuditLogger audit)
    : IFeedbackExportStoredMutationBoundary
{
    public async Task<FeedbackExportCancellationReceipt?> CancelAsync(FeedbackExportExecutionKey key,
        FeedbackExportScope scope, Func<string, CancellationToken, Task<bool>> authorizeCurrentAsync,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var sourceTenantId = scope.Presentation?.TenantId ?? scope.WorkspaceSurvey?.TenantId;
        if (key.TenantId != sourceTenantId || dbContext.ActiveTenantId != key.TenantId ||
            !currentUser.IsAuthenticated || currentUser.UserId != key.RequesterId)
            return null;

        if (dbContext.Database.CurrentTransaction is not null || dbContext.ChangeTracker.HasChanges())
            throw new InvalidOperationException("Stored export cancellation requires an isolated unit of work.");

        await using var transaction = await dbContext.Database.BeginTransactionAsync(cancellationToken);
        var store = new EfFeedbackExportExecutionStore(dbContext, clock);
        var current = await store.ReadForUpdateAsync(key, cancellationToken, scope);
        if (current is null)
            return null;

        // Current project and workspace reads must bypass tracked authority
        // snapshots in the same context used for the cancellation transaction.
        var projectReads = new ProjectRepository(dbContext);
        Task<bool> ReauthorizeAsync(CancellationToken token) =>
            projectReads.ReadCurrentAuthorizationAsync(inner => authorizeCurrentAsync(current.Mode, inner), token);

        if (!await ReauthorizeAsync(cancellationToken))
            return null;

        if (current.State == SurveyFeedbackExportExecutionState.Cancelled)
            return Receipt(current);

        var cancelled = await store.TryCancelAsync(key, current.VersionNo, cancellationToken);
        if (cancelled is null)
            return null;

        const string action = IFeedbackExportStoredMutationBoundary.CancellationAuditAction;
        try
        {
            await audit.LogAsync(new AuditLogEntry(key.RequesterId, action, "SurveyFeedbackCsv", key.ExportRequestId,
                WorkspaceId: scope.WorkspaceId, ProjectId: scope.ProjectId, TenantId: key.TenantId), cancellationToken);
            if (dbContext.ChangeTracker.Entries<AuditLog>().Count(entry => entry.State == EntityState.Added &&
                entry.Entity.TenantId == key.TenantId && entry.Entity.ActorUserId == key.RequesterId &&
                entry.Entity.Action == action && entry.Entity.EntityId == key.ExportRequestId &&
                entry.Entity.WorkspaceId == scope.WorkspaceId && entry.Entity.ProjectId == scope.ProjectId) != 1)
                throw new InvalidOperationException("Expected one required stored export cancellation audit.");

            await dbContext.SaveChangesAsync(acceptAllChangesOnSuccess: false, cancellationToken);
            if (!await ReauthorizeAsync(cancellationToken))
                return null;

            await transaction.CommitAsync(cancellationToken);
            return Receipt(cancelled);
        }
        finally
        {
            foreach (var entry in dbContext.ChangeTracker.Entries<AuditLog>().Where(entry =>
                entry.State == EntityState.Added && entry.Entity.TenantId == key.TenantId && entry.Entity.Action == action &&
                entry.Entity.EntityId == key.ExportRequestId).ToArray())
                entry.State = EntityState.Detached;
        }
    }

    private static FeedbackExportCancellationReceipt Receipt(SurveyFeedbackExportExecution execution) =>
        new(execution.ExportRequestId, execution.VersionNo, execution.AttemptCount);
}
