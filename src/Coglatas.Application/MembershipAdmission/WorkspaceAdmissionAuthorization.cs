using Coglatas.Application.Common;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Domain.Enums;

namespace Coglatas.Application.MembershipAdmission;

public enum WorkspaceAdmissionOperation
{
    Issue,
    Submit,
    Review,
    Revoke
}

/// <summary>
/// Current server-read facts only. An adapter must obtain these from persisted
/// state and independently verified identity, never from request DTOs or claims
/// about workspace roles. Null means current evidence could not be established.
/// This preflight is not a transaction-level authorization grant.
/// </summary>
public sealed record WorkspaceAdmissionAuthoritySnapshot(
    Guid TenantId, Guid WorkspaceId, Guid UserId, Guid SessionId,
    bool ActiveSession, bool ActiveAccount, bool ActiveTenant, bool ActiveWorkspace,
    bool ActiveTenantIdentity, bool VerifiedIdentity,
    MembershipStatus? WorkspaceMembershipStatus, WorkspaceRole? WorkspaceRole);

public interface IWorkspaceAdmissionAuthorityReader
{
    Task<WorkspaceAdmissionAuthoritySnapshot?> ReadCurrentAsync(Guid tenantId, Guid workspaceId,
        Guid userId, Guid sessionId, CancellationToken cancellationToken);
}

/// <summary>
/// Candidate preflight for an existing, authenticated Tenant account. A later
/// transaction owner must recheck the same prerequisites under current persisted
/// authority before changing link/request or membership state. Not wired to DI.
/// </summary>
public sealed class WorkspaceAdmissionAuthorization(
    ICurrentUser currentUser, ICurrentTenant currentTenant, IWorkspaceAdmissionAuthorityReader authority)
{
    public async Task<bool> CanPrepareAsync(Guid workspaceId, WorkspaceAdmissionOperation operation,
        CancellationToken cancellationToken = default)
    {
        if (!Enum.IsDefined(operation) || workspaceId == Guid.Empty ||
            !CurrentUserIdentity.TryGetAuthenticatedUserId(currentUser, out var userId) ||
            userId == Guid.Empty || currentUser.SessionId is not { } sessionId || sessionId == Guid.Empty ||
            currentTenant is not { IsAvailable: true, IsPlatformScope: false } ||
            currentTenant.TenantId == Guid.Empty)
        {
            return false;
        }

        var tenantId = currentTenant.TenantId;
        var facts = await authority.ReadCurrentAsync(tenantId, workspaceId, userId, sessionId, cancellationToken);
        if (facts is null || !facts.ActiveSession || !facts.ActiveAccount || !facts.ActiveTenant ||
            !facts.ActiveWorkspace || !facts.ActiveTenantIdentity ||
            facts.TenantId != tenantId || facts.WorkspaceId != workspaceId ||
            facts.UserId != userId || facts.SessionId != sessionId ||
            !currentUser.IsAuthenticated || currentUser.UserId != userId || currentUser.SessionId != sessionId ||
            currentTenant is not { IsAvailable: true, IsPlatformScope: false } || currentTenant.TenantId != tenantId)
        {
            return false;
        }

        return operation switch
        {
            // Initial candidate does not admit accounts from outside the Tenant,
            // or implicitly restore/change an existing Workspace membership.
            WorkspaceAdmissionOperation.Submit => facts.VerifiedIdentity &&
                facts.WorkspaceMembershipStatus is null && facts.WorkspaceRole is null,
            WorkspaceAdmissionOperation.Issue or WorkspaceAdmissionOperation.Review or WorkspaceAdmissionOperation.Revoke =>
                facts.WorkspaceMembershipStatus == MembershipStatus.Active &&
                facts.WorkspaceRole is WorkspaceRole.Owner or WorkspaceRole.Admin,
            _ => false
        };
    }
}
