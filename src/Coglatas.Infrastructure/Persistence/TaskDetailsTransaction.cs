using System.Data;
using Coglatas.Application.Common;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Projects;
using Coglatas.Domain.Enums;
using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace Coglatas.Infrastructure.Persistence;

public sealed class TaskDetailsTransaction(
    AppDbContext dbContext,
    ITaskCommandUnitOfWork unitOfWork) : ITaskDetailsTransaction
{
    public async Task<Result<CanonicalTaskResponse>> ExecuteAsync(
        Guid taskId,
        ICurrentUser actor,
        Func<CancellationToken, Task<Result<CanonicalTaskResponse>>> operation,
        CancellationToken cancellationToken)
    {
        if (!actor.IsAuthenticated || actor.UserId is not { } user || dbContext.ActiveTenantId is not { } tenant)
            return Missing();

        if (!dbContext.Database.IsNpgsql() || dbContext.Database.CurrentTransaction is not null ||
            System.Transactions.Transaction.Current is not null || dbContext.ChangeTracker.HasChanges() ||
            dbContext.ChangeTracker.QueryTrackingBehavior != QueryTrackingBehavior.TrackAll)
            return Result<CanonicalTaskResponse>.Failure("TASK_CONFLICT|Task requires an independent request.");

        var session = actor.SessionId;
        var committed = false;
        try
        {
            await using var transaction = await dbContext.Database.BeginTransactionAsync(
                IsolationLevel.Serializable, cancellationToken);
            await ProjectWriteAuthority.RefreshAuthorityAsync(dbContext, cancellationToken);
            var project = await dbContext.TaskItems.AsNoTracking()
                .Where(t => t.Id == taskId && t.TenantId == tenant && t.DeletedAt == null)
                .Select(t => (Guid?)t.ProjectId).SingleOrDefaultAsync(cancellationToken);
            if (!project.HasValue) return Missing();

            var account = await dbContext.TenantUsers.AsNoTracking()
                .Where(m => m.TenantId == tenant && m.UserId == user && m.Status == TenantUserStatus.Active &&
                            m.Tenant!.Status == TenantStatus.Active && m.Tenant.DeletedAt == null &&
                            m.User!.Status == UserStatus.Active && m.User.DeletedAt == null)
                .Select(m => (SystemRole?)m.User!.SystemRole).SingleOrDefaultAsync(cancellationToken);
            if (!account.HasValue || (session.HasValue && account != actor.SystemRole)) return Missing();

            // The existing command saves its effects, then computes the response on
            // this same snapshot. Even a returned failure rolls the transaction back.
            var result = await operation(cancellationToken);
            if (!result.IsSuccess) return result;

            // The Task UPDATE protects its assignment, creator and parent references.
            // Unlike activation, PATCH need not update the Project itself.
            await dbContext.Database.ExecuteSqlAsync($"""
                SELECT 1 FROM projects WHERE "TenantId"={tenant} AND "Id"={project.Value} FOR SHARE
                """, cancellationToken);
            if (!await ProjectWriteAuthority.ProtectAuthorityAsync(
                    dbContext, tenant, project.Value, user, session, false, cancellationToken))
                return Missing();

            await transaction.CommitAsync(cancellationToken);
            committed = true;
            return result;
        }
        catch (Exception error) when (error.GetBaseException() is PostgresException
               { SqlState: PostgresErrorCodes.SerializationFailure or PostgresErrorCodes.DeadlockDetected })
        {
            return Result<CanonicalTaskResponse>.Failure("TASK_STALE_VERSION|Task has changed. Refetch and retry.");
        }
        finally
        {
            if (!committed) unitOfWork.ClearTaskCommandTracking();
        }
    }

    private static Result<CanonicalTaskResponse> Missing() =>
        Result<CanonicalTaskResponse>.Failure("TASK_NOT_FOUND|Task not found.");
}
