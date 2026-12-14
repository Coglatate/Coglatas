using System.Data;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.MembershipAdmission;
using Coglatas.Domain.Enums;
using Coglatas.Domain.MembershipAdmission;
using Coglatas.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Infrastructure.MembershipAdmission;

/// <summary>
/// Opt-in query candidate for the same AppDbContext model and locked authority
/// used by the command candidate. No credentials or applicant email addresses
/// are included in any result. Not registered in production DI.
/// </summary>
public sealed class AppDbContextWorkspaceAdmissionReadStore(IDbContextFactory<AppDbContext> contextFactory,
    IClock clock, IWorkspaceAdmissionTransactionAuthority<AppDbContext> authority) : IWorkspaceAdmissionReadStore
{
    public async Task<WorkspaceAdmissionPage<WorkspaceAdmissionLinkListItem, WorkspaceAdmissionLinkCursor>?> ListLinksAsync(
        WorkspaceAdmissionActor actor, Guid workspaceId, int take, WorkspaceAdmissionLinkCursor? after,
        CancellationToken cancellationToken)
    {
        if (!WorkspaceAdmissionReadLimits.ValidLinkPage(take, after))
            return null;

        await using var db = await contextFactory.CreateDbContextAsync(cancellationToken);
        if (!CanRead(db, actor, workspaceId))
            return null;

        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted, cancellationToken);
        if (!await CanManageAsync(db, actor, workspaceId, cancellationToken))
            return null;

        var query = db.Set<WorkspaceAdmissionLink>().AsNoTracking().Where(row =>
            row.TenantId == actor.TenantId && row.WorkspaceId == workspaceId);
        if (after is not null)
            query = query.Where(row => row.IssuedAtUtc < after.IssuedAtUtc ||
                row.IssuedAtUtc == after.IssuedAtUtc && row.Id.CompareTo(after.LinkId) < 0);

        var rows = await query.OrderByDescending(row => row.IssuedAtUtc).ThenByDescending(row => row.Id)
            .Take(take + 1)
            .Select(row => new WorkspaceAdmissionLinkListItem(row.Id, row.IssuedAtUtc, row.ExpiresAtUtc,
                row.RevokedAtUtc, row.RequestLimit, row.SubmittedRequestCount, row.VersionNo))
            .ToListAsync(cancellationToken);
        if (db.ActiveTenantId != actor.TenantId)
            return null;

        var items = rows.Take(take).ToArray();
        var next = rows.Count > take ? new WorkspaceAdmissionLinkCursor(items[^1].IssuedAtUtc, items[^1].LinkId) : null;
        await transaction.CommitAsync(cancellationToken);
        return new WorkspaceAdmissionPage<WorkspaceAdmissionLinkListItem, WorkspaceAdmissionLinkCursor>(
            workspaceId, items, next);
    }

    public async Task<WorkspaceAdmissionPage<WorkspaceAdmissionRequestListItem, WorkspaceAdmissionRequestCursor>?> ListRequestsAsync(
        WorkspaceAdmissionActor actor, Guid workspaceId, int take, WorkspaceAdmissionRequestCursor? after,
        CancellationToken cancellationToken)
    {
        if (!WorkspaceAdmissionReadLimits.ValidRequestPage(take, after))
            return null;

        await using var db = await contextFactory.CreateDbContextAsync(cancellationToken);
        if (!CanRead(db, actor, workspaceId))
            return null;

        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted, cancellationToken);
        if (!await CanManageAsync(db, actor, workspaceId, cancellationToken))
            return null;

        var requests = db.Set<WorkspaceAdmissionRequest>().AsNoTracking().Where(row =>
            row.TenantId == actor.TenantId && row.WorkspaceId == workspaceId);
        if (after is not null)
            requests = requests.Where(row => row.RequestedAtUtc < after.RequestedAtUtc ||
                row.RequestedAtUtc == after.RequestedAtUtc && (row.LinkId.CompareTo(after.LinkId) < 0 ||
                    row.LinkId == after.LinkId && row.Id.CompareTo(after.RequestId) < 0));

        var now = clock.UtcNow;
        var query = from request in requests
            join link in db.Set<WorkspaceAdmissionLink>().AsNoTracking()
                on new { request.TenantId, request.WorkspaceId, Id = request.LinkId }
                equals new { link.TenantId, link.WorkspaceId, link.Id }
            join user in db.Users.AsNoTracking() on request.ApplicantUserId equals user.Id
            orderby request.RequestedAtUtc descending, request.LinkId descending, request.Id descending
            select new WorkspaceAdmissionRequestListItem(request.LinkId, request.Id,
                user.DeletedAt == null && user.Status == UserStatus.Active ? user.DisplayName : null,
                request.RequestedAtUtc, link.ExpiresAtUtc, request.Status,
                request.VersionNo, link.VersionNo,
                request.Status == WorkspaceAdmissionRequestStatus.Pending && request.ApplicantUserId != actor.UserId &&
                link.RevokedAtUtc == null && link.ChangedAtUtc <= now && link.ExpiresAtUtc > now);

        // ReviewAllowed is only a versioned presentation hint. Approval must
        // independently recheck current applicant verification and eligibility.
        var rows = await query.Take(take + 1).ToListAsync(cancellationToken);
        if (db.ActiveTenantId != actor.TenantId)
            return null;

        var items = rows.Take(take).ToArray();
        var next = rows.Count > take
            ? new WorkspaceAdmissionRequestCursor(items[^1].RequestedAtUtc, items[^1].LinkId, items[^1].RequestId)
            : null;
        await transaction.CommitAsync(cancellationToken);
        return new WorkspaceAdmissionPage<WorkspaceAdmissionRequestListItem, WorkspaceAdmissionRequestCursor>(
            workspaceId, items, next);
    }

    public async Task<WorkspaceAdmissionApplicantView?> ReadOwnAsync(WorkspaceAdmissionActor actor,
        string credentialHash, CancellationToken cancellationToken)
    {
        if (!WorkspaceAdmissionCredentials.IsCanonicalHash(credentialHash))
            return null;

        await using var db = await contextFactory.CreateDbContextAsync(cancellationToken);
        if (!CanRead(db, actor))
            return null;

        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted, cancellationToken);
        var credential = await db.Set<WorkspaceAdmissionStoredCredential>().AsNoTracking().SingleOrDefaultAsync(row =>
            row.TenantId == actor.TenantId && row.TokenHash == credentialHash, cancellationToken);
        if (credential is null)
            return null;

        var scope = new WorkspaceAdmissionScope(credential.TenantId, credential.WorkspaceId);
        var link = await PostgreSqlWorkspaceAdmissionStore<AppDbContext>.LockLinkAsync(db, scope,
            credential.LinkId, cancellationToken);
        if (link is null)
            return null;

        var facts = await authority.ReadLockedAsync(db, actor, scope.WorkspaceId, cancellationToken);
        if (!WorkspaceAdmissionAuthorityPolicy.HasCurrentIdentity(actor, scope.WorkspaceId, facts))
            return null;

        var own = await db.Set<WorkspaceAdmissionRequest>().AsNoTracking().SingleOrDefaultAsync(row =>
            row.TenantId == scope.TenantId && row.WorkspaceId == scope.WorkspaceId &&
            row.LinkId == link.Id && row.ApplicantUserId == actor.UserId, cancellationToken);
        var canSubmit = WorkspaceAdmissionAuthorityPolicy.Allows(actor, scope.WorkspaceId,
            WorkspaceAdmissionOperation.Submit, facts);
        // An existing active Member may read only their own approved receipt.
        // Revoked verification, unrelated membership and invalid tokens must
        // not reveal Workspace names or other applicants' information.
        var ownApprovedMembership = own?.Status == WorkspaceAdmissionRequestStatus.Approved &&
            facts?.WorkspaceMembershipStatus == MembershipStatus.Active;
        if (!canSubmit && !ownApprovedMembership)
            return null;

        var now = clock.UtcNow;
        if (own is null && (link.RevokedAtUtc.HasValue || link.ChangedAtUtc > now ||
                            link.ExpiresAtUtc <= now || link.SubmittedRequestCount >= link.RequestLimit))
            return null;

        var status = own?.Status switch
        {
            null => "eligible",
            WorkspaceAdmissionRequestStatus.Pending => "pending",
            WorkspaceAdmissionRequestStatus.Approved => "approved",
            WorkspaceAdmissionRequestStatus.Rejected => "rejected",
            _ => null
        };
        if (status is null)
            return null;

        var name = await db.Workspaces.AsNoTracking().Where(row =>
                row.TenantId == scope.TenantId && row.Id == scope.WorkspaceId &&
                row.Status == WorkspaceStatus.Active && row.DeletedAt == null)
            .Select(row => row.Name).SingleOrDefaultAsync(cancellationToken);
        if (string.IsNullOrWhiteSpace(name) || db.ActiveTenantId != actor.TenantId)
            return null;

        await transaction.CommitAsync(cancellationToken);
        return new WorkspaceAdmissionApplicantView(scope.WorkspaceId, name, status, own?.Id);
    }

    private static bool CanRead(AppDbContext db, WorkspaceAdmissionActor actor, Guid? workspaceId = null) =>
        db.Database.IsNpgsql() && db.ActiveTenantId == actor.TenantId &&
        actor.TenantId != Guid.Empty && actor.UserId != Guid.Empty && actor.SessionId != Guid.Empty &&
        workspaceId != Guid.Empty;

    private async Task<bool> CanManageAsync(AppDbContext db, WorkspaceAdmissionActor actor, Guid workspaceId,
        CancellationToken cancellationToken) =>
        WorkspaceAdmissionAuthorityPolicy.Allows(actor, workspaceId, WorkspaceAdmissionOperation.Review,
            await authority.ReadLockedAsync(db, actor, workspaceId, cancellationToken));
}
