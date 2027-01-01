using Coglatas.Application.Common.Interfaces;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Infrastructure.Persistence;

public sealed class StudentRecordExportGrantRepository(AppDbContext dbContext) : IStudentRecordExportGrantRepository
{
    public void RequireIndependentRequest()
    {
        if (!dbContext.Database.IsNpgsql() || dbContext.Database.CurrentTransaction is not null ||
            System.Transactions.Transaction.Current is not null || dbContext.ChangeTracker.HasChanges())
            throw new InvalidOperationException("An export requires an independent PostgreSQL request.");
    }

    public async Task<ExportPackageGrant?> GetAsync(Guid exportPackageGrantId, CancellationToken cancellationToken = default)
    {
        RequireTransaction();
        var tenant = dbContext.ActiveTenantId;
        var tracked = dbContext.ExportPackageGrants.Local.FirstOrDefault(g => g.Id == exportPackageGrantId);
        if (tracked is not null && dbContext.Entry(tracked).State != EntityState.Unchanged)
            throw new InvalidOperationException("Cannot refresh a grant with pending changes.");

        // Serialize attempts on the grant and read a fresh row even when this scope tracked it earlier.
        var grant = await dbContext.ExportPackageGrants.FromSql($"""
            SELECT * FROM export_package_grants
            WHERE "TenantId" = {tenant} AND "Id" = {exportPackageGrantId}
            FOR UPDATE
            """).AsNoTracking().SingleOrDefaultAsync(cancellationToken);
        if (grant is null) return null;
        if (tracked is null)
        {
            dbContext.Attach(grant);
            return grant;
        }
        var entry = dbContext.Entry(tracked);
        entry.CurrentValues.SetValues(grant);
        entry.OriginalValues.SetValues(grant);
        return tracked;
    }

    public async Task<DateTimeOffset?> LockExportScopeAsync(
        Guid studentRecordId, ICurrentUser actor, CancellationToken cancellationToken = default)
    {
        RequireTransaction();
        if (dbContext.ActiveTenantId is not { } tenant || actor.UserId is not { } user ||
            actor.SessionId is not { } session || actor.SystemRole is not { } role)
            return null;

        // A positive result locks every supporting row. A missing row cannot supply authority
        // via a subsequent insert. Workspace status, role and field policy are read under these locks.
        var scope = await dbContext.Database.SqlQuery<LockedScope>($"""
            SELECT s."ExpiresAt", u."SystemRole"
            FROM users u
            JOIN sessions s ON s."UserId" = u."Id" AND s."Id" = {session}
                AND s."AccountGeneration" = u."SessionGeneration" AND s."RevokedAt" IS NULL
            JOIN tenants t ON t."Id" = {tenant} AND t."Status" = 'Active' AND t."DeletedAt" IS NULL
            JOIN tenant_users tu ON tu."TenantId" = t."Id" AND tu."UserId" = u."Id" AND tu."Status" = 'Active'
            JOIN workspaces w ON w."TenantId" = t."Id" AND w."DeletedAt" IS NULL AND w."Status" IN ('Active', 'Archived')
            JOIN workspace_members wm ON wm."TenantId" = t."Id" AND wm."WorkspaceId" = w."Id"
                AND wm."UserId" = u."Id" AND wm."Status" = 'Active'
            JOIN student_records r ON r."TenantId" = t."Id" AND r."WorkspaceId" = w."Id" AND r."Id" = {studentRecordId}
            WHERE u."Id" = {user} AND u."Status" = 'Active' AND u."DeletedAt" IS NULL
            FOR SHARE OF u, s, t, tu, w, wm, r
            """).SingleOrDefaultAsync(cancellationToken);
        if (scope is null || !Enum.TryParse<SystemRole>(scope.SystemRole, out var persistedRole) || role != persistedRole)
            return null;

        // Use the primary clock after any waits. PostgreSQL CURRENT_TIMESTAMP is transaction-start time.
        var now = await dbContext.Database.SqlQuery<DateTimeOffset>(
            $"SELECT clock_timestamp() AS \"Value\"").SingleAsync(cancellationToken);
        return now < scope.ExpiresAt ? now : null;
    }

    private void RequireTransaction()
    {
        if (!dbContext.Database.IsNpgsql() || dbContext.Database.CurrentTransaction is null)
            throw new InvalidOperationException("A PostgreSQL export transaction is required.");
    }

    private sealed class LockedScope
    {
        public required DateTimeOffset ExpiresAt { get; init; }
        public required string SystemRole { get; init; }
    }

    public async Task AddAsync(ExportPackageGrant grant, CancellationToken cancellationToken = default)
    {
        await dbContext.ExportPackageGrants.AddAsync(grant, cancellationToken);
    }
}
