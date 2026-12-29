using System.Collections.Immutable;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Projects;
using Coglatas.Application.Tenancy;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace Coglatas.Infrastructure.Persistence;

public sealed partial class EfCreateIdempotencyCoordinator : IProjectCreateCommit
{
    public async Task<IdempotentCreateResult<Project>> ExecuteProjectAsync(
        CreateIdempotencyContext context,
        Func<CancellationToken, Task<Project>> stageCreation,
        Func<Guid, CancellationToken, Task<Project?>> loadCommittedResource,
        Func<Project, CancellationToken, Task> beforeCommit,
        CancellationToken cancellationToken)
    {
        try
        {
            return await ExecuteGuardedAsync(context, stageCreation, loadCommittedResource, beforeCommit, cancellationToken);
        }
        catch (Exception exception) when (IsConfirmedAbort(exception))
        {
            dbContext.ChangeTracker.Clear();
            taskExecutionScopes?.ClearPendingSourcePolicyDocuments();
            throw new ProjectCreateRetryException(exception);
        }
    }

    private static bool IsConfirmedAbort(Exception error) =>
        error.GetBaseException() is PostgresException
        {
            SqlState: PostgresErrorCodes.SerializationFailure or PostgresErrorCodes.DeadlockDetected
        };

    public async Task<ProjectCreateAuthority> ReadAuthorityAsync(
        ProjectCreateScope scope, bool forCommit, CancellationToken cancellationToken)
    {
        var (tenant, actor, session, workspace, group) = scope;
        var create = CapabilityKeys.ProjectCreate;
        var visibility = CapabilityKeys.ProjectVisibilityManage;
        if (forCommit)
        {
            if (dbContext.Database.CurrentTransaction is null)
                throw new InvalidOperationException("Project authority locks require the creation transaction.");

            // Every UPDATE or DELETE of a supporting row conflicts with FOR SHARE.
            // Lock first, then read in a separate statement after any waits.
            await dbContext.Database.ExecuteSqlAsync($"""
                SELECT 1 FROM users WHERE "Id"={actor} FOR SHARE;
                SELECT 1 FROM sessions WHERE "Id"={session} AND "UserId"={actor} FOR SHARE;
                SELECT 1 FROM tenants WHERE "Id"={tenant} FOR SHARE;
                SELECT 1 FROM tenant_users WHERE "TenantId"={tenant} AND "UserId"={actor} ORDER BY "Id" FOR SHARE;
                SELECT 1 FROM workspaces WHERE "TenantId"={tenant} AND "Id"={workspace} FOR SHARE;
                SELECT 1 FROM workspace_members WHERE "TenantId"={tenant} AND "WorkspaceId"={workspace}
                    AND "UserId"={actor} FOR SHARE;
                SELECT 1 FROM groups WHERE "TenantId"={tenant} AND "WorkspaceId"={workspace} AND "Id"={group} FOR SHARE;
                SELECT 1 FROM group_members WHERE "TenantId"={tenant} AND "GroupId"={group} AND "UserId"={actor} FOR SHARE;
                SELECT 1 FROM capability_grants WHERE "TenantId"={tenant} AND "SubjectUserId"={actor}
                    AND "CapabilityKey" IN ({create},{visibility})
                    AND (("ScopeType"='Tenant' AND "ScopeId"={tenant})
                      OR ("ScopeType"='Workspace' AND "ScopeId"={workspace}))
                    ORDER BY "Id" FOR SHARE
                """, cancellationToken);
        }

        // A single MVCC snapshot records every possible supporting path, including
        // paths hidden by a short-circuit in the options or preflight checks.
        var rows = await dbContext.Database.SqlQuery<AuthorityRow>($"""
            SELECT concat_ws('/', u.xmin, t.xmin, tu."Id", tu.xmin) AS "AccountRevision",
                   CASE WHEN wm."Id" IS NOT NULL AND ({group}::uuid IS NULL OR g."Id" IS NOT NULL)
                       THEN concat_ws('/', w.xmin, wm."Id", wm.xmin, g.xmin) END AS "WorkspaceRevision",
                   w."Status" AS "WorkspaceStatus", wm."Role" AS "WorkspaceRole",
                   wm."Id" AS "WorkspaceMemberId", gm."Id" AS "GroupMemberId",
                   gm."Role" AS "GroupRole", gm.xmin::text AS "GroupRevision",
                   s."ExpiresAt" AS "SessionExpiresAtUtc",
                   c."ScopeType" AS "GrantScope", c."Id" AS "GrantId", c.xmin::text AS "GrantRevision", c."CapabilityKey" AS "GrantKey",
                   c."GrantedAt" AS "GrantedAtUtc", c."ExpiresAt" AS "ExpiresAtUtc"
            FROM users u
            JOIN tenant_users tu ON tu."UserId"=u."Id" AND tu."TenantId"={tenant} AND tu."Status"='Active'
            JOIN tenants t ON t."Id"=tu."TenantId" AND t."Status"='Active' AND t."DeletedAt" IS NULL
            LEFT JOIN sessions s ON s."Id"={session} AND s."UserId"=u."Id"
                AND s."AccountGeneration"=u."SessionGeneration" AND s."RevokedAt" IS NULL
            LEFT JOIN workspaces w ON w."Id"={workspace} AND w."TenantId"=t."Id"
                AND w."DeletedAt" IS NULL AND w."Status" IN ('Active','Archived')
            LEFT JOIN workspace_members wm ON wm."WorkspaceId"=w."Id" AND wm."TenantId"=t."Id"
                AND wm."UserId"=u."Id" AND wm."Status"='Active'
            LEFT JOIN groups g ON g."Id"={group} AND g."TenantId"=t."Id" AND g."WorkspaceId"=w."Id"
                AND g."Status"='Active' AND g."DeletedAt" IS NULL
            LEFT JOIN group_members gm ON gm."GroupId"=g."Id" AND gm."TenantId"=t."Id" AND gm."UserId"=u."Id"
            LEFT JOIN capability_grants c ON c."TenantId"=t."Id" AND c."SubjectUserId"=u."Id"
                AND c."CapabilityKey" IN ({create},{visibility}) AND c."VersionNo">0 AND c."RevokedAt" IS NULL
                AND ((c."ScopeType"='Workspace' AND c."ScopeId"=w."Id")
                  OR (c."ScopeType"='Tenant' AND c."ScopeId"=t."Id"))
            WHERE u."Id"={actor} AND u."Status"='Active' AND u."DeletedAt" IS NULL
            """).ToListAsync(cancellationToken);

        var now = await dbContext.Database.SqlQuery<DateTimeOffset>(
            $"SELECT clock_timestamp() AS \"Value\"").SingleAsync(cancellationToken);
        var row = rows.FirstOrDefault();
        return new ProjectCreateAuthority(
            row?.AccountRevision, row?.WorkspaceRevision, row?.WorkspaceStatus == nameof(WorkspaceStatus.Archived),
            scope, row?.WorkspaceMemberId, ParseWorkspaceRole(row?.WorkspaceRole),
            row?.GroupMemberId, ParseGroupRole(row?.GroupRole), row?.GroupRevision,
            session.HasValue ? row?.SessionExpiresAtUtc ?? DateTimeOffset.MinValue : null,
            rows.Where(r => r.GrantId.HasValue).Select(r => new ProjectCreateGrant(
                r.GrantKey!, r.GrantId!.Value, r.GrantRevision!, r.GrantedAtUtc!.Value, r.ExpiresAtUtc,
                r.GrantScope switch
                {
                    nameof(CapabilityScopeType.Tenant) => CapabilityScopeType.Tenant,
                    nameof(CapabilityScopeType.Workspace) => CapabilityScopeType.Workspace,
                    _ => throw new InvalidOperationException("Unexpected Project grant scope.")
                })).ToImmutableArray(), now);
    }

    private static WorkspaceRole? ParseWorkspaceRole(string? value) =>
        Enum.TryParse<WorkspaceRole>(value, out var role) && role.ToString() == value ? role : null;

    private static GroupRole? ParseGroupRole(string? value) =>
        Enum.TryParse<GroupRole>(value, out var role) && role.ToString() == value ? role : null;

    private sealed class AuthorityRow
    {
        public required string AccountRevision { get; init; }
        public required string? WorkspaceRevision { get; init; }
        public required string? WorkspaceStatus { get; init; }
        public required Guid? WorkspaceMemberId { get; init; }
        public required Guid? GroupMemberId { get; init; }
        public required string? GrantScope { get; init; }
        public required string? WorkspaceRole { get; init; }
        public required string? GroupRole { get; init; }
        public required string? GroupRevision { get; init; }
        public required DateTimeOffset? SessionExpiresAtUtc { get; init; }
        public required Guid? GrantId { get; init; }
        public required string? GrantKey { get; init; }
        public required string? GrantRevision { get; init; }
        public required DateTimeOffset? GrantedAtUtc { get; init; }
        public required DateTimeOffset? ExpiresAtUtc { get; init; }
    }
}
