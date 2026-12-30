using Coglatas.Domain.Entities;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Infrastructure.Persistence;

internal static class ProjectWriteAuthority
{
    internal static async Task RefreshAuthorityAsync(AppDbContext dbContext, CancellationToken cancellationToken)
    {
        foreach (var entry in dbContext.ChangeTracker.Entries().Where(e =>
                     e.Entity is User or Tenant or TenantUser or Workspace or WorkspaceMember or
                         Group or GroupMember or Project or ProjectMember or TaskItem).ToArray())
        {
            await entry.ReloadAsync(cancellationToken);
        }
    }

    internal static async Task<bool> ProtectAuthorityAsync(
        AppDbContext dbContext, Guid tenant, Guid project, Guid actor, Guid? session,
        bool includeParticipants, CancellationToken cancellationToken)
    {
        // The caller already holds the Project row, protecting parent keys and visibility.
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
                AND ({includeParticipants} OR "UserId"={actor}) ORDER BY "Id" FOR SHARE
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
}
