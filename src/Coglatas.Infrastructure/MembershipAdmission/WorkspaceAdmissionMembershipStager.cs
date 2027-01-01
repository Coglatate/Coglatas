using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.MembershipAdmission;
using Coglatas.Application.Realtime;
using Coglatas.Application.Workspaces;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Infrastructure.Audit;
using Coglatas.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Infrastructure.MembershipAdmission;

/// <summary>
/// Server-owned selection after the Admission command has validated and locked
/// the request and current identity. This is not an HTTP DTO or proof of approval.
/// </summary>
public sealed record WorkspaceAdmissionMembershipIntent(Guid RequestId, Guid ApplicantUserId);

/// <summary>
/// Unregistered, transaction-local bridge to the actual Workspace membership
/// repository, canonical WorkspaceGeneral synchronizer, required audit and
/// transactional authorization outbox. It never saves or commits.
///
/// Caller must own the same AppDbContext transaction, lock current authority
/// and verified applicant facts, and validate the admission request transition.
/// If this method returns false or throws, the owner must abort the complete
/// approval transaction and discard its context. No runtime entry point may
/// invoke this helper independently of that qualified command boundary.
/// </summary>
public sealed class WorkspaceAdmissionMembershipStager(AppDbContext db, ICurrentTenant currentTenant,
    ICurrentUser currentUser, IClock clock)
{
    public const string RequiredAuditAction = "Security.WorkspaceAdmissionMembershipGranted";

    public async Task<bool> StageAsync(Guid tenantId, Guid workspaceId,
        IReadOnlyList<WorkspaceAdmissionMembershipIntent?>? intents, CancellationToken cancellationToken = default)
    {
        if (!db.Database.IsNpgsql() || db.Database.CurrentTransaction is null ||
            tenantId == Guid.Empty || workspaceId == Guid.Empty || db.ActiveTenantId != tenantId ||
            currentTenant is not { IsAvailable: true, IsPlatformScope: false } ||
            currentTenant.TenantId != tenantId ||
            currentUser is not { IsAuthenticated: true, UserId: { } actorId, SessionId: { } sessionId } ||
            actorId == Guid.Empty || sessionId == Guid.Empty || intents is null || intents.Count is < 1 or > 50)
            return false;

        var selections = intents.OfType<WorkspaceAdmissionMembershipIntent>().ToArray();
        if (selections.Length != intents.Count ||
            selections.Any(item => item.RequestId == Guid.Empty ||
                item.ApplicantUserId == Guid.Empty || item.ApplicantUserId == actorId) ||
            selections.Select(item => item.RequestId).Distinct().Count() != selections.Length ||
            selections.Select(item => item.ApplicantUserId).Distinct().Count() != selections.Length)
            return false;

        // Defense-in-depth reads under the caller-owned authority locks.
        // These reads alone do not prove verified identity or prevent every
        // concurrent parent/account change; registration remains prohibited.
        var now = clock.UtcNow;
        if (!await db.Workspaces.AsNoTracking().AnyAsync(workspace =>
                workspace.TenantId == tenantId && workspace.Id == workspaceId &&
                workspace.Status == WorkspaceStatus.Active && workspace.DeletedAt == null, cancellationToken) ||
            !await db.Sessions.AsNoTracking().AnyAsync(session =>
                session.Id == sessionId && session.UserId == actorId && session.RevokedAt == null &&
                session.ExpiresAt > now && session.User != null &&
                session.AccountGeneration == session.User.SessionGeneration &&
                session.User.Status == UserStatus.Active && session.User.DeletedAt == null, cancellationToken) ||
            !await db.WorkspaceMembers.AsNoTracking().AnyAsync(member =>
                member.TenantId == tenantId && member.WorkspaceId == workspaceId &&
                member.UserId == actorId && member.Status == MembershipStatus.Active &&
                (member.Role == WorkspaceRole.Owner || member.Role == WorkspaceRole.Admin), cancellationToken))
            return false;

        var applicantIds = selections.Select(item => item.ApplicantUserId).ToArray();
        var requiredTenantUsers = applicantIds.Append(actorId).ToArray();
        var admittedCount = await db.TenantUsers.AsNoTracking().CountAsync(member =>
            member.TenantId == tenantId && Enumerable.Contains(requiredTenantUsers, member.UserId) &&
            member.Status == TenantUserStatus.Active && member.User != null &&
            member.User.Status == UserStatus.Active && member.User.DeletedAt == null &&
            member.Tenant != null && member.Tenant.Status == TenantStatus.Active &&
            member.Tenant.DeletedAt == null, cancellationToken);
        if (admittedCount != requiredTenantUsers.Length)
            return false;

        // Never reactivate or elevate an existing Workspace relationship.
        var existingWorkspace = await db.WorkspaceMembers.AsNoTracking().AnyAsync(member =>
            member.TenantId == tenantId && member.WorkspaceId == workspaceId &&
            Enumerable.Contains(applicantIds, member.UserId), cancellationToken);
        var trackedWorkspace = db.ChangeTracker.Entries<WorkspaceMember>().Any(entry =>
            entry.Entity.TenantId == tenantId && entry.Entity.WorkspaceId == workspaceId &&
            applicantIds.Contains(entry.Entity.UserId));
        if (!WorkspaceAdmissionMembershipPolicy.AllowsNewRelationship(existingWorkspace, trackedWorkspace))
            return false;

        var canonical = await db.Conversations.AsNoTracking().SingleOrDefaultAsync(conversation =>
            conversation.TenantId == tenantId && conversation.WorkspaceId == workspaceId &&
            conversation.ProjectId == null && conversation.DefaultKind == ConversationDefaultKind.WorkspaceGeneral,
            cancellationToken);
        if (!WorkspaceAdmissionMembershipPolicy.AllowsCanonicalGeneral(tenantId, workspaceId, canonical))
            return false;

        // The general synchronizer can preserve historic explicit conversation
        // roles. Admission must not implicitly restore such an old relationship.
        var existingGeneral = await db.ConversationMembers.AsNoTracking().AnyAsync(member =>
            member.TenantId == tenantId && member.ConversationId == canonical.Id &&
            Enumerable.Contains(applicantIds, member.UserId), cancellationToken);
        var trackedGeneral = db.ChangeTracker.Entries<ConversationMember>().Any(entry =>
            entry.Entity.TenantId == tenantId && entry.Entity.ConversationId == canonical.Id &&
            applicantIds.Contains(entry.Entity.UserId));
        if (!WorkspaceAdmissionMembershipPolicy.AllowsNewRelationship(existingGeneral, trackedGeneral))
            return false;

        if (currentUser is not { IsAuthenticated: true } || currentUser.UserId != actorId ||
            currentUser.SessionId != sessionId || db.ActiveTenantId != tenantId ||
            !currentTenant.IsAvailable || currentTenant.IsPlatformScope || currentTenant.TenantId != tenantId)
            return false;

        // Every dependency below receives the exact caller-owned context.
        var workspaces = new WorkspaceRepository(db);
        var publisher = new AuthorizationStateChangePublisher(
            new TransactionalOutbox(new OutboxEventRepository(db), currentTenant, clock), currentTenant, clock);
        var general = new WorkspaceGeneralMembershipSynchronizer(new DefaultConversationStore(db),
            currentTenant, clock, publisher, new TenantRepository(db));
        var audit = new DbAuditLogger(db, clock, currentUser, currentTenant);

        foreach (var selection in selections.OrderBy(item => item.ApplicantUserId))
        {
            var member = new WorkspaceMember
            {
                TenantId = tenantId,
                WorkspaceId = workspaceId,
                UserId = selection.ApplicantUserId,
                Role = WorkspaceRole.Member,
                Status = MembershipStatus.Active,
                JoinedAt = now
            };
            await workspaces.AddMemberAsync(member, cancellationToken);
            var synchronized = await general.StageAsync(member, actorId, cancellationToken);
            if (!synchronized.IsSuccess)
                throw new InvalidOperationException("Required admission membership synchronization failed.");

            // A Security-prefixed action uses the existing audit logger's
            // fail-closed branch; never pass credentials or applicant names.
            await audit.LogAsync(new AuditLogEntry(actorId, RequiredAuditAction, "Workspace",
                workspaceId, WorkspaceId: workspaceId, TenantId: tenantId,
                Metadata: new Dictionary<string, object?>
                {
                    ["admissionRequestId"] = selection.RequestId,
                    ["affectedUserId"] = selection.ApplicantUserId
                }), cancellationToken);
            await publisher.PublishAsync(tenantId, selection.ApplicantUserId, "workspace",
                workspaceId, "granted", cancellationToken);
        }

        if (currentUser is not { IsAuthenticated: true } || currentUser.UserId != actorId ||
            currentUser.SessionId != sessionId || db.ActiveTenantId != tenantId ||
            !currentTenant.IsAvailable || currentTenant.IsPlatformScope || currentTenant.TenantId != tenantId)
            throw new InvalidOperationException("Admission context changed while staging membership.");

        return true;
    }
}
