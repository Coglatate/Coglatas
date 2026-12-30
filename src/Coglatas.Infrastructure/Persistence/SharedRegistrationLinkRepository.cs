using System.Transactions;
using Coglatas.Application.Auth;
using Coglatas.Application.Common;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.MembershipAdmission;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace Coglatas.Infrastructure.Persistence;

/// <summary>
/// PostgreSQL transaction boundary for shared registration. Never resolves a link
/// across tenants or falls back to a non-locking provider.
/// </summary>
public sealed class SharedRegistrationLinkRepository(AppDbContext db, IUnitOfWork unitOfWork, IClock clock)
    : ISharedRegistrationLinkRepository
{
    private const string Unavailable = "Registration link or account is unavailable.";

    public async Task<Result<T>> ExecuteAsync<T>(Func<CancellationToken, Task<Result<T>>> operation,
        CancellationToken cancellationToken)
    {
        if (!db.Database.IsNpgsql() || db.ActiveTenantId is not { } tenantId || tenantId == Guid.Empty ||
            db.Database.CurrentTransaction is not null || Transaction.Current is not null ||
            db.Database.GetEnlistedTransaction() is not null || db.ChangeTracker.HasChanges())
            return Result<T>.Failure(Unavailable);

        // Avoid reusing stale tracked entities after acquiring database locks.
        db.ChangeTracker.Clear();
        try
        {
            return await unitOfWork.ExecuteInTransactionAsync(operation, cancellationToken);
        }
        catch (DbUpdateConcurrencyException)
        {
            return Result<T>.Failure(Unavailable);
        }
        catch (DbUpdateException ex) when (ex.InnerException is PostgresException
        {
            SqlState: PostgresErrorCodes.UniqueViolation,
            ConstraintName: "IX_users_Email" or "IX_users_NormalizedEmail" or
                "IX_tenant_users_TenantId_UserId" or "IX_workspace_members_TenantId_WorkspaceId_UserId"
        })
        {
            // The unit of work rolls back the entire registration, including its slot.
            return Result<T>.Failure(Unavailable);
        }
    }

    public Task<SharedRegistrationPreview?> FindPreviewAsync(string tokenHash, CancellationToken cancellationToken)
    {
        if (db.ActiveTenantId is not { } tenantId || tenantId == Guid.Empty)
            return Task.FromResult<SharedRegistrationPreview?>(null);

        var now = clock.UtcNow;
        return (from link in db.SharedRegistrationLinks.AsNoTracking()
                join workspace in db.Workspaces.AsNoTracking()
                    on new { link.TenantId, Id = link.WorkspaceId } equals new { workspace.TenantId, workspace.Id }
                join tenant in db.Tenants.AsNoTracking() on link.TenantId equals tenant.Id
                where link.TenantId == tenantId && link.TokenHash == tokenHash &&
                      link.RevokedAtUtc == null && link.IssuedAtUtc <= now && now < link.ExpiresAtUtc &&
                      workspace.Status == WorkspaceStatus.Active && workspace.DeletedAt == null &&
                      tenant.Status == TenantStatus.Active && tenant.DeletedAt == null
                select new SharedRegistrationPreview(workspace.Id, workspace.Name, link.ExpiresAtUtc, link.EnableOwnSurveyAuthoring))
            .SingleOrDefaultAsync(cancellationToken);
    }

    public async Task<SharedRegistrationLink?> FindRegistrationLinkForUpdateAsync(string tokenHash,
        CancellationToken cancellationToken)
    {
        if (db.ActiveTenantId is not { } tenantId || !HasTransaction(tenantId)) return null;

        var link = await db.SharedRegistrationLinks.FromSqlInterpolated($"""
            SELECT * FROM shared_registration_links
            WHERE "TenantId" = {tenantId} AND "TokenHash" = {tokenHash}
            FOR UPDATE
            """).SingleOrDefaultAsync(cancellationToken);
        if (link is null) return null;

        await LockTenantAsync(tenantId, cancellationToken);
        await LockWorkspaceAsync(tenantId, link.WorkspaceId, cancellationToken);
        return await IsActiveScopeAsync(tenantId, link.WorkspaceId, cancellationToken) ? link : null;
    }

    public Task<SharedRegistrationLink?> FindManagedLinkForUpdateAsync(Guid tenantId, Guid workspaceId,
        Guid linkId, CancellationToken cancellationToken) =>
        !HasTransaction(tenantId) ? Task.FromResult<SharedRegistrationLink?>(null) :
            db.SharedRegistrationLinks.FromSqlInterpolated($"""
                SELECT * FROM shared_registration_links
                WHERE "TenantId" = {tenantId} AND "WorkspaceId" = {workspaceId} AND "Id" = {linkId}
                FOR UPDATE
                """).SingleOrDefaultAsync(cancellationToken);

    public async Task<bool> LockCurrentParticipantAsync(Guid userId, Guid sessionId,
        CancellationToken cancellationToken)
    {
        if (db.ActiveTenantId is not { } tenantId || !HasTransaction(tenantId) ||
            userId == Guid.Empty || sessionId == Guid.Empty) return false;

        await db.Database.ExecuteSqlInterpolatedAsync($"""
            SELECT 1 FROM users WHERE "Id" = {userId} FOR SHARE
            """, cancellationToken);
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            SELECT 1 FROM sessions WHERE "Id" = {sessionId} AND "UserId" = {userId} FOR SHARE
            """, cancellationToken);
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            SELECT 1 FROM tenant_users
            WHERE "TenantId" = {tenantId} AND "UserId" = {userId} FOR SHARE
            """, cancellationToken);

        return await db.Sessions.AsNoTracking().AnyAsync(row => row.Id == sessionId &&
            row.UserId == userId && row.RevokedAt == null && row.ExpiresAt > clock.UtcNow &&
            row.User != null && row.User.DeletedAt == null && row.User.Status == UserStatus.Active &&
            row.AccountGeneration == row.User.SessionGeneration, cancellationToken);
    }

    public async Task<bool> LockCurrentManagerAsync(WorkspaceAdmissionActor actor, Guid workspaceId,
        CancellationToken cancellationToken)
    {
        if (!HasTransaction(actor.TenantId) || actor.UserId == Guid.Empty || actor.SessionId == Guid.Empty ||
            workspaceId == Guid.Empty) return false;

        await LockTenantAsync(actor.TenantId, cancellationToken);
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            SELECT 1 FROM users WHERE "Id" = {actor.UserId} FOR SHARE
            """, cancellationToken);
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            SELECT 1 FROM sessions WHERE "Id" = {actor.SessionId} AND "UserId" = {actor.UserId} FOR SHARE
            """, cancellationToken);
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            SELECT 1 FROM tenant_users
            WHERE "TenantId" = {actor.TenantId} AND "UserId" = {actor.UserId} FOR SHARE
            """, cancellationToken);
        await LockWorkspaceAsync(actor.TenantId, workspaceId, cancellationToken);
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            SELECT 1 FROM workspace_members
            WHERE "TenantId" = {actor.TenantId} AND "WorkspaceId" = {workspaceId} AND "UserId" = {actor.UserId}
            FOR SHARE
            """, cancellationToken);

        var user = await db.Users.AsNoTracking().SingleOrDefaultAsync(
            row => row.Id == actor.UserId && row.DeletedAt == null && row.Status == UserStatus.Active,
            cancellationToken);
        if (user is null || !await IsActiveScopeAsync(actor.TenantId, workspaceId, cancellationToken)) return false;

        return await db.Sessions.AsNoTracking().AnyAsync(row => row.Id == actor.SessionId &&
                row.UserId == actor.UserId && row.RevokedAt == null && row.ExpiresAt > clock.UtcNow &&
                row.AccountGeneration == user.SessionGeneration, cancellationToken) &&
            await db.TenantUsers.AsNoTracking().AnyAsync(row => row.TenantId == actor.TenantId &&
                row.UserId == actor.UserId && row.Status == TenantUserStatus.Active, cancellationToken) &&
            await db.WorkspaceMembers.AsNoTracking().AnyAsync(row => row.TenantId == actor.TenantId &&
                row.WorkspaceId == workspaceId && row.UserId == actor.UserId &&
                row.Status == MembershipStatus.Active &&
                (row.Role == WorkspaceRole.Owner || row.Role == WorkspaceRole.Admin), cancellationToken);
    }

    public async Task<IReadOnlyList<SharedRegistrationLinkMetadata>> ListMetadataAsync(Guid tenantId, Guid workspaceId,
        int skip, int take, CancellationToken cancellationToken)
    {
        if (!HasTransaction(tenantId) || skip < 0 || take is < 1 or > 51)
            throw new InvalidOperationException("A bounded, authorized registration-link transaction is required.");

        return await db.SharedRegistrationLinks.AsNoTracking()
            .Where(row => row.TenantId == tenantId && row.WorkspaceId == workspaceId)
            .OrderByDescending(row => row.IssuedAtUtc).ThenBy(row => row.Id)
            .Skip(skip).Take(take)
            .Select(row => new SharedRegistrationLinkMetadata(row.Id, row.WorkspaceId,
                row.RegistrationLimit, row.RegistrationCount, row.IssuedAtUtc, row.ExpiresAtUtc,
                row.RevokedAtUtc, row.VersionNo, row.EnableOwnSurveyAuthoring)).ToListAsync(cancellationToken);
    }

    public async Task AddAsync(SharedRegistrationLink link, CancellationToken cancellationToken)
    {
        if (!HasTransaction(link.TenantId))
            throw new InvalidOperationException("A scoped registration-link transaction is required.");
        await db.SharedRegistrationLinks.AddAsync(link, cancellationToken);
    }

    private bool HasTransaction(Guid tenantId) => tenantId != Guid.Empty && db.ActiveTenantId == tenantId &&
        db.Database.IsNpgsql() && db.Database.CurrentTransaction is not null;

    private Task<int> LockTenantAsync(Guid tenantId, CancellationToken cancellationToken) =>
        db.Database.ExecuteSqlInterpolatedAsync($"""
            SELECT 1 FROM tenants WHERE "Id" = {tenantId} FOR SHARE
            """, cancellationToken);

    // Match the workspace-membership write fence in AppDbContext; do not upgrade a shared lock.
    private Task<int> LockWorkspaceAsync(Guid tenantId, Guid workspaceId, CancellationToken cancellationToken) =>
        db.Database.ExecuteSqlInterpolatedAsync($"""
            SELECT 1 FROM workspaces WHERE "TenantId" = {tenantId} AND "Id" = {workspaceId} FOR UPDATE
            """, cancellationToken);

    private async Task<bool> IsActiveScopeAsync(Guid tenantId, Guid workspaceId, CancellationToken cancellationToken) =>
        HasTransaction(tenantId) &&
        await db.Tenants.AsNoTracking().AnyAsync(row => row.Id == tenantId &&
            row.Status == TenantStatus.Active && row.DeletedAt == null, cancellationToken) &&
        await db.Workspaces.AsNoTracking().AnyAsync(row => row.TenantId == tenantId && row.Id == workspaceId &&
            row.Status == WorkspaceStatus.Active && row.DeletedAt == null, cancellationToken);
}
