using System.Diagnostics.CodeAnalysis;
using Coglatas.Application.Common;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Domain.Enums;
using Coglatas.Domain.MembershipAdmission;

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

/// <summary>Server-captured identity, never an HTTP command DTO.</summary>
public sealed record WorkspaceAdmissionActor(Guid TenantId, Guid UserId, Guid SessionId)
{
    internal static WorkspaceAdmissionActor? Capture(ICurrentUser currentUser, ICurrentTenant currentTenant)
    {
        if (!CurrentUserIdentity.TryGetAuthenticatedUserId(currentUser, out var userId) ||
            userId == Guid.Empty || currentUser.SessionId is not { } sessionId || sessionId == Guid.Empty ||
            currentTenant is not { IsAvailable: true, IsPlatformScope: false } ||
            currentTenant.TenantId == Guid.Empty)
        {
            return null;
        }

        return new WorkspaceAdmissionActor(currentTenant.TenantId, userId, sessionId);
    }
}

/// <summary>Shared predicate for preflight and a transaction-owned current facts read.</summary>
public static class WorkspaceAdmissionAuthorityPolicy
{
    public static bool HasCurrentIdentity(WorkspaceAdmissionActor actor, Guid workspaceId,
        [NotNullWhen(true)] WorkspaceAdmissionAuthoritySnapshot? facts) =>
        workspaceId != Guid.Empty && actor.TenantId != Guid.Empty && actor.UserId != Guid.Empty &&
        actor.SessionId != Guid.Empty &&
        facts is { ActiveSession: true, ActiveAccount: true, ActiveTenant: true,
            ActiveWorkspace: true, ActiveTenantIdentity: true } &&
        facts.TenantId == actor.TenantId && facts.WorkspaceId == workspaceId &&
        facts.UserId == actor.UserId && facts.SessionId == actor.SessionId;

    /// <summary>
    /// Verified nonmembers may read their own request or current eligibility.
    /// An active member may recover only their exact own approved receipt.
    /// Both cases still require current account, session and scoped identity.
    /// </summary>
    public static bool AllowsOwnReceipt(WorkspaceAdmissionActor actor, Guid workspaceId, Guid linkId,
        WorkspaceAdmissionAuthoritySnapshot? facts, WorkspaceAdmissionRequest? own)
    {
        if (linkId == Guid.Empty || !HasCurrentIdentity(actor, workspaceId, facts))
            return false;

        if (own is not null && (own.TenantId != actor.TenantId || own.WorkspaceId != workspaceId ||
            own.LinkId != linkId || own.ApplicantUserId != actor.UserId))
            return false;

        return Allows(actor, workspaceId, WorkspaceAdmissionOperation.Submit, facts) ||
            (own?.Status == WorkspaceAdmissionRequestStatus.Approved &&
             facts.WorkspaceMembershipStatus == MembershipStatus.Active);
    }

    public static bool Allows(WorkspaceAdmissionActor actor, Guid workspaceId,
        WorkspaceAdmissionOperation operation, WorkspaceAdmissionAuthoritySnapshot? facts)
    {
        if (!Enum.IsDefined(operation) || !HasCurrentIdentity(actor, workspaceId, facts))
            return false;

        return operation switch
        {
            WorkspaceAdmissionOperation.Submit => facts.VerifiedIdentity &&
                facts.WorkspaceMembershipStatus is null && facts.WorkspaceRole is null,
            WorkspaceAdmissionOperation.Issue or WorkspaceAdmissionOperation.Review or WorkspaceAdmissionOperation.Revoke =>
                facts.WorkspaceMembershipStatus == MembershipStatus.Active &&
                facts.WorkspaceRole is WorkspaceRole.Owner or WorkspaceRole.Admin,
            _ => false
        };
    }
}

/// <summary>
/// Candidate preflight, not a mutation authorization boundary. The transaction
/// owner independently obtains current facts and applies the same predicate.
/// </summary>
public sealed class WorkspaceAdmissionAuthorization(
    ICurrentUser currentUser, ICurrentTenant currentTenant, IWorkspaceAdmissionAuthorityReader authority)
{
    public async Task<bool> CanPrepareAsync(Guid workspaceId, WorkspaceAdmissionOperation operation,
        CancellationToken cancellationToken = default)
    {
        var actor = WorkspaceAdmissionActor.Capture(currentUser, currentTenant);
        if (actor is null || !Enum.IsDefined(operation) || workspaceId == Guid.Empty)
            return false;

        var facts = await authority.ReadCurrentAsync(actor.TenantId, workspaceId, actor.UserId,
            actor.SessionId, cancellationToken);
        return WorkspaceAdmissionActor.Capture(currentUser, currentTenant) == actor &&
               WorkspaceAdmissionAuthorityPolicy.Allows(actor, workspaceId, operation, facts);
    }
}
