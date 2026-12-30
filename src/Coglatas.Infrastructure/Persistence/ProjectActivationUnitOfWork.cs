using System.Data;
using Coglatas.Application.Common;
using Coglatas.Application.Projects;
using Coglatas.Domain.Entities;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Npgsql;

namespace Coglatas.Infrastructure.Persistence;

/// <summary>
/// Owns the complete WPC-02D activation transaction. SERIALIZABLE gives one
/// coherent database snapshot for current authorization, Project state and
/// configured workflow defaults/templates, then commits every staged effect once.
/// </summary>
public sealed class ProjectActivationUnitOfWork(AppDbContext dbContext) : IProjectActivationUnitOfWork
{
    public async Task<Result> ExecuteActivationAsync(
        ProjectActivationScope scope,
        Func<CancellationToken, Task<Result>> operation,
        CancellationToken cancellationToken = default)
    {
        if (dbContext.Database.CurrentTransaction is not null)
        {
            return DependencyFailure("A nested Project activation transaction is not allowed.");
        }

        if (dbContext.ChangeTracker.HasChanges() ||
            dbContext.ChangeTracker.QueryTrackingBehavior != QueryTrackingBehavior.TrackAll)
        {
            return DependencyFailure("Project activation requires a clean tracking context.");
        }

        IDbContextTransaction? transaction = null;
        try
        {
            transaction = await dbContext.Database.BeginTransactionAsync(
                IsolationLevel.Serializable,
                cancellationToken);

            // Authentication can have loaded the actor and Tenant before the snapshot.
            // Never let EF identity resolution substitute those values for current facts.
            await RefreshAuthorityAsync(cancellationToken);
            var result = await operation(cancellationToken);
            if (!result.IsSuccess)
            {
                await RollbackAndClearAsync(transaction);
                return result;
            }

            await dbContext.SaveChangesAsync(cancellationToken);
            if (!await ProtectAuthorityAsync(scope, cancellationToken))
            {
                await RollbackAndClearAsync(transaction);
                return Result.Failure(new ApplicationErrorDetail(
                    "AuthenticationRequired", "Authentication is required."));
            }

            await transaction.CommitAsync(cancellationToken);
            return Result.Success();
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            await RollbackAndClearAsync(transaction);
            throw;
        }
        catch (DbUpdateConcurrencyException)
        {
            await RollbackAndClearAsync(transaction);
            return ConcurrentModification();
        }
        catch (Exception exception) when (ContainsPostgresConflict(exception))
        {
            // EF Core/Npgsql can add provider/ORM wrappers around a PostgreSQL
            // serialization, unique-key or deadlock error. The SQLSTATE is the
            // authoritative signal; preserve the WPC concurrency contract even
            // when PostgresException is not the immediate caught exception.
            await RollbackAndClearAsync(transaction);
            return ConcurrentModification();
        }
        catch (DbUpdateException)
        {
            await RollbackAndClearAsync(transaction);
            return DependencyFailure("Project activation persistence failed.");
        }
        catch (NpgsqlException)
        {
            // Includes connection/open/begin/commit provider failures that occur
            // outside SaveChangesAsync. They are dependency failures, not 500s.
            await RollbackAndClearAsync(transaction);
            return DependencyFailure("Project activation persistence is unavailable.");
        }
        catch (TimeoutException)
        {
            await RollbackAndClearAsync(transaction);
            return DependencyFailure("Project activation persistence is unavailable.");
        }
        catch (InvalidOperationException)
        {
            await RollbackAndClearAsync(transaction);
            return DependencyFailure("Project activation persistence failed.");
        }
        finally
        {
            if (transaction is not null)
            {
                await transaction.DisposeAsync();
            }
        }
    }

    private async Task RefreshAuthorityAsync(CancellationToken cancellationToken)
    {
        foreach (var entry in dbContext.ChangeTracker.Entries().Where(e =>
                     e.Entity is User or Tenant or TenantUser or Workspace or WorkspaceMember or
                         Group or GroupMember or Project or ProjectMember).ToArray())
        {
            await entry.ReloadAsync(cancellationToken);
        }
    }

    private async Task<bool> ProtectAuthorityAsync(ProjectActivationScope scope, CancellationToken cancellationToken)
    {
        var (tenant, project, actor, session) = scope;
        // The Project UPDATE already protects its parents' identities and visibility.
        // In SERIALIZABLE, a concurrent UPDATE/DELETE since our snapshot aborts the
        // locking read (40001). Later writers wait until commit or rollback. Protect
        // every explicit participant used to provision ProjectGeneral, not just the actor.
        await dbContext.Database.ExecuteSqlAsync($"""
            SELECT 1 FROM users WHERE "Id"={actor} FOR SHARE;
            SELECT 1 FROM sessions WHERE "Id"={session.GetValueOrDefault()} AND "UserId"={actor} FOR SHARE;
            SELECT 1 FROM tenants WHERE "Id"={tenant} FOR SHARE;
            SELECT 1 FROM tenant_users WHERE "TenantId"={tenant} AND "UserId"={actor} ORDER BY "Id" FOR SHARE;
            SELECT 1 FROM workspaces w JOIN projects p ON p."Id"={project} AND p."TenantId"={tenant}
                LEFT JOIN groups g ON g."Id"=p."GroupId" AND g."TenantId"={tenant}
                WHERE w."TenantId"={tenant} AND w."Id" IN (p."WorkspaceId", g."WorkspaceId")
                ORDER BY w."Id" FOR SHARE OF w;
            SELECT 1 FROM workspace_members m JOIN projects p ON p."Id"={project} AND p."TenantId"={tenant}
                LEFT JOIN groups g ON g."Id"=p."GroupId" AND g."TenantId"={tenant}
                WHERE m."TenantId"={tenant} AND m."UserId"={actor}
                  AND m."WorkspaceId" IN (p."WorkspaceId", g."WorkspaceId") ORDER BY m."Id" FOR SHARE OF m;
            SELECT 1 FROM groups g JOIN projects p ON p."GroupId"=g."Id"
                WHERE p."Id"={project} AND p."TenantId"={tenant} AND g."TenantId"={tenant} FOR SHARE OF g;
            SELECT 1 FROM group_members m JOIN projects p ON p."GroupId"=m."GroupId"
                WHERE p."Id"={project} AND p."TenantId"={tenant} AND m."TenantId"={tenant}
                  AND m."UserId"={actor} FOR SHARE OF m;
            SELECT 1 FROM project_members WHERE "TenantId"={tenant} AND "ProjectId"={project}
                ORDER BY "Id" FOR SHARE
            """, cancellationToken);

        // The HTTP boundary always supplies a session. Sample expiry on the primary
        // after lock waits, preserving the existing sessionless service fixtures.
        return session is null || await dbContext.Database.SqlQuery<bool>($"""
            SELECT EXISTS (
                SELECT 1 FROM sessions s JOIN users u ON s."UserId"=u."Id"
                WHERE s."Id"={session.Value} AND u."Id"={actor} AND s."RevokedAt" IS NULL
                  AND s."AccountGeneration"=u."SessionGeneration" AND s."ExpiresAt">clock_timestamp()
            ) AS "Value"
            """).SingleAsync(cancellationToken);
    }

    private async Task RollbackAndClearAsync(IDbContextTransaction? transaction)
    {
        if (transaction is not null)
        {
            try
            {
                await transaction.RollbackAsync(CancellationToken.None);
            }
            catch
            {
                // The original failure remains authoritative.
            }
        }

        // Prevent any losing/failed activation graph from leaking into later work
        // in this scoped context, including failures before a transaction starts.
        dbContext.ChangeTracker.Clear();
    }

    private static bool ContainsPostgresConflict(Exception exception)
    {
        if (exception is PostgresException postgres && IsConflict(postgres))
        {
            return true;
        }

        if (exception is AggregateException aggregate)
        {
            foreach (var inner in aggregate.InnerExceptions)
            {
                if (ContainsPostgresConflict(inner))
                {
                    return true;
                }
            }

            return false;
        }

        return exception.InnerException is not null &&
               ContainsPostgresConflict(exception.InnerException);
    }

    private static bool IsConflict(PostgresException exception) =>
        exception.SqlState is
            "23505" or // unique_violation
            "40001" or // serialization_failure
            "40P01";   // deadlock_detected

    private static Result ConcurrentModification() =>
        Result.Failure(new ApplicationErrorDetail(
            "ConcurrentModification",
            "Project activation raced another current mutation. Refetch the Project before retrying.",
            Target: "project"));

    private static Result DependencyFailure(string message) =>
        Result.Failure(new ApplicationErrorDetail(
            "DependencyUnavailable",
            message));
}
