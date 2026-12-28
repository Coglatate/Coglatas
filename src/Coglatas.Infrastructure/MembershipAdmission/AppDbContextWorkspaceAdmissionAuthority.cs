using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.MembershipAdmission;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Domain.MembershipAdmission;
using Coglatas.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Infrastructure.MembershipAdmission;

/// <summary>
/// Required independently verified identity evidence. Implementations must
/// read current persisted evidence using this exact locked transaction.
/// A claimed email/domain or a join credential is not sufficient.
/// No production evidence source is registered.
/// </summary>
public interface IWorkspaceAdmissionVerifiedIdentitySource
{
    Task<bool> IsVerifiedLockedAsync(AppDbContext db, Guid tenantId, Guid userId,
        CancellationToken cancellationToken);
}

/// <summary>
/// Unregistered current-facts adapter over existing account, session, Tenant
/// and Workspace tables. Shared row locks preserve current persisted facts
/// against updates while the command runs. The complete lock order against
/// other production writers and RLS must be qualified before registration.
/// </summary>
public sealed class AppDbContextWorkspaceAdmissionAuthority(IClock clock,
    IWorkspaceAdmissionVerifiedIdentitySource verifiedIdentity) : IWorkspaceAdmissionTransactionAuthority<AppDbContext>
{
    public async Task<bool> PrepareApprovalLocksAsync(AppDbContext db, WorkspaceAdmissionActor actor,
        WorkspaceAdmissionScope scope, IReadOnlyList<Guid> applicantUserIds, CancellationToken cancellationToken)
    {
        if (!CanRead(db, scope.TenantId, scope.WorkspaceId, actor.UserId) ||
            actor.TenantId != scope.TenantId || actor.SessionId == Guid.Empty ||
            applicantUserIds.Count is < 1 or > WorkspaceAdmissionReviewBatch.MaximumItems ||
            applicantUserIds.Any(id => id == Guid.Empty || id == actor.UserId))
            return false;

        // Cheap refusal before taking additional account locks. This is not
        // authority: all facts are checked again after the required locks.
        if (!await db.WorkspaceMembers.AsNoTracking().AnyAsync(row =>
                row.TenantId == scope.TenantId && row.WorkspaceId == scope.WorkspaceId &&
                row.UserId == actor.UserId && row.Status == MembershipStatus.Active &&
                (row.Role == WorkspaceRole.Owner || row.Role == WorkspaceRole.Admin), cancellationToken))
            return false;

        var userIds = applicantUserIds.Append(actor.UserId).Distinct().ToArray();
        // Existing invite acceptance locks the account before acquiring the
        // Workspace save fence. Acquire every involved account first; never
        // wait for an applicant account while holding the Workspace lock.
        await db.Database.ExecuteSqlInterpolatedAsync(
            $"SELECT 1 FROM tenants WHERE \"Id\" = {scope.TenantId} FOR SHARE", cancellationToken);
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            SELECT 1 FROM users WHERE "Id" = ANY({userIds}) ORDER BY "Id" FOR SHARE
            """, cancellationToken);
        await db.Database.ExecuteSqlInterpolatedAsync(
            $"SELECT 1 FROM sessions WHERE \"Id\" = {actor.SessionId} AND \"UserId\" = {actor.UserId} FOR SHARE",
            cancellationToken);
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            SELECT 1 FROM tenant_users WHERE "TenantId" = {scope.TenantId} AND "UserId" = ANY({userIds})
            ORDER BY "UserId", "Id" FOR SHARE
            """, cancellationToken);

        // AppDbContext.SaveChanges acquires this same FOR UPDATE fence for a
        // WorkspaceMember mutation. Acquire it directly, not by upgrading a
        // shared lock. Workspace-member row checks follow the write fence.
        await db.Database.ExecuteSqlInterpolatedAsync(
            $"SELECT 1 FROM workspaces WHERE \"TenantId\" = {scope.TenantId} AND \"Id\" = {scope.WorkspaceId} FOR UPDATE",
            cancellationToken);
        return db.ActiveTenantId == scope.TenantId;
    }

    public async Task<WorkspaceAdmissionAuthoritySnapshot?> ReadLockedAsync(AppDbContext db,
        WorkspaceAdmissionActor actor, Guid workspaceId, CancellationToken cancellationToken)
    {
        if (!CanRead(db, actor.TenantId, workspaceId, actor.UserId) || actor.SessionId == Guid.Empty)
            return null;

        await LockIdentityAsync(db, actor.TenantId, workspaceId, actor.UserId, actor.SessionId, cancellationToken);
        var identity = await ReadIdentityAsync(db, actor.TenantId, workspaceId, actor.UserId, cancellationToken);
        if (identity is null)
            return null;

        var session = await db.Sessions.AsNoTracking().SingleOrDefaultAsync(row =>
            row.Id == actor.SessionId && row.UserId == actor.UserId, cancellationToken);
        if (session is null || session.RevokedAt.HasValue || session.ExpiresAt <= clock.UtcNow ||
            session.AccountGeneration != identity.User.SessionGeneration)
            return null;

        var verified = identity.Member is null &&
            await verifiedIdentity.IsVerifiedLockedAsync(db, actor.TenantId, actor.UserId, cancellationToken);
        if (db.ActiveTenantId != actor.TenantId)
            return null;

        return new WorkspaceAdmissionAuthoritySnapshot(actor.TenantId, workspaceId, actor.UserId,
            actor.SessionId, true, true, true, true, true, verified, identity.Member?.Status, identity.Member?.Role);
    }

    public async Task<WorkspaceAdmissionApplicantSnapshot?> ReadApplicantLockedAsync(AppDbContext db,
        WorkspaceAdmissionScope scope, Guid applicantUserId, CancellationToken cancellationToken)
    {
        if (!CanRead(db, scope.TenantId, scope.WorkspaceId, applicantUserId))
            return null;

        await LockIdentityAsync(db, scope.TenantId, scope.WorkspaceId, applicantUserId, null, cancellationToken);
        var identity = await ReadIdentityAsync(db, scope.TenantId, scope.WorkspaceId, applicantUserId, cancellationToken);
        if (identity is null)
            return null;

        var verified = identity.Member is null &&
            await verifiedIdentity.IsVerifiedLockedAsync(db, scope.TenantId, applicantUserId, cancellationToken);
        return db.ActiveTenantId == scope.TenantId
            ? new WorkspaceAdmissionApplicantSnapshot(scope.TenantId, scope.WorkspaceId, applicantUserId,
                true, true, verified, identity.Member is not null)
            : null;
    }

    private static bool CanRead(AppDbContext db, Guid tenantId, Guid workspaceId, Guid userId) =>
        db.Database.IsNpgsql() && db.Database.CurrentTransaction is not null &&
        tenantId != Guid.Empty && workspaceId != Guid.Empty && userId != Guid.Empty &&
        db.ActiveTenantId == tenantId;

    private static async Task LockIdentityAsync(AppDbContext db, Guid tenantId, Guid workspaceId,
        Guid userId, Guid? sessionId, CancellationToken cancellationToken)
    {
        // Parent/identity locks are shared. The command first owns its scoped
        // admission link locks. Existing membership uniqueness handles an
        // insertion racing an absent member row; no existing row is restored.
        await db.Database.ExecuteSqlInterpolatedAsync(
            $"SELECT 1 FROM tenants WHERE \"Id\" = {tenantId} FOR SHARE", cancellationToken);
        await db.Database.ExecuteSqlInterpolatedAsync(
            $"SELECT 1 FROM users WHERE \"Id\" = {userId} FOR SHARE", cancellationToken);
        if (sessionId.HasValue)
            await db.Database.ExecuteSqlInterpolatedAsync(
                $"SELECT 1 FROM sessions WHERE \"Id\" = {sessionId.Value} AND \"UserId\" = {userId} FOR SHARE",
                cancellationToken);
        await db.Database.ExecuteSqlInterpolatedAsync(
            $"SELECT 1 FROM tenant_users WHERE \"TenantId\" = {tenantId} AND \"UserId\" = {userId} FOR SHARE",
            cancellationToken);
        await db.Database.ExecuteSqlInterpolatedAsync(
            $"SELECT 1 FROM workspaces WHERE \"TenantId\" = {tenantId} AND \"Id\" = {workspaceId} FOR SHARE",
            cancellationToken);
        await db.Database.ExecuteSqlInterpolatedAsync(
            $"SELECT 1 FROM workspace_members WHERE \"TenantId\" = {tenantId} AND \"WorkspaceId\" = {workspaceId} AND \"UserId\" = {userId} FOR SHARE",
            cancellationToken);
    }

    private static async Task<Identity?> ReadIdentityAsync(AppDbContext db, Guid tenantId,
        Guid workspaceId, Guid userId, CancellationToken cancellationToken)
    {
        var user = await db.Users.AsNoTracking().SingleOrDefaultAsync(row =>
            row.Id == userId && row.Status == UserStatus.Active && row.DeletedAt == null, cancellationToken);
        if (user is null ||
            !await db.Tenants.AsNoTracking().AnyAsync(row => row.Id == tenantId &&
                row.Status == TenantStatus.Active && row.DeletedAt == null, cancellationToken) ||
            !await db.TenantUsers.AsNoTracking().AnyAsync(row => row.TenantId == tenantId &&
                row.UserId == userId && row.Status == TenantUserStatus.Active, cancellationToken) ||
            !await db.Workspaces.AsNoTracking().AnyAsync(row => row.Id == workspaceId && row.TenantId == tenantId &&
                row.Status == WorkspaceStatus.Active && row.DeletedAt == null, cancellationToken))
            return null;

        var member = await db.WorkspaceMembers.AsNoTracking().SingleOrDefaultAsync(row =>
            row.TenantId == tenantId && row.WorkspaceId == workspaceId && row.UserId == userId, cancellationToken);
        return new Identity(user, member);
    }

    private sealed record Identity(User User, WorkspaceMember? Member);
}
