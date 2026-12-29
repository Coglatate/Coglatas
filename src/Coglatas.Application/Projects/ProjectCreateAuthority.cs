using System.Collections.Immutable;
using Coglatas.Application.Common;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Tenancy;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;

namespace Coglatas.Application.Projects;

public sealed record ProjectCreateScope(Guid TenantId, Guid ActorId, Guid? SessionId, Guid WorkspaceId, Guid? GroupId)
{
    public override string ToString() => nameof(ProjectCreateScope);
}

public enum ProjectCreateSourceKind { WorkspaceRole, BoundGroupRole, TenantGrant, WorkspaceGrant }

public readonly record struct ProjectCreateSource(ProjectCreateSourceKind Kind, Guid ScopeId, Guid AssignmentId);

public sealed record ProjectCreateGrant(
    string Key, Guid Id, string Revision, DateTimeOffset GrantedAtUtc, DateTimeOffset? ExpiresAtUtc,
    CapabilityScopeType ScopeType)
{
    public override string ToString() => nameof(ProjectCreateGrant);
}

// Revisions are opaque, short-lived observations for this command only.
public sealed record ProjectCreateAuthority(
    string? AccountRevision, string? WorkspaceRevision, bool Archived,
    ProjectCreateScope Scope, Guid? WorkspaceMemberId, WorkspaceRole? WorkspaceRole,
    Guid? GroupMemberId, GroupRole? GroupRole, string? GroupRevision,
    DateTimeOffset? SessionExpiresAtUtc, ImmutableArray<ProjectCreateGrant> Grants,
    DateTimeOffset ObservedAtUtc)
{
    public override string ToString() => nameof(ProjectCreateAuthority);

    // These are positive inputs only. Mandatory conditions are checked separately.
    public IEnumerable<AuthorityContribution<ProjectCreateSource>> Contributions()
    {
        var workspace = ProjectCreateRoleTemplate.ForWorkspace(WorkspaceRole);
        if (WorkspaceMemberId is { } member && WorkspaceRevision is not null)
        {
            var source = new ProjectCreateSource(ProjectCreateSourceKind.WorkspaceRole, Scope.WorkspaceId, member);
            if (workspace.GrantsCreate)
                yield return new(Scope.TenantId, Scope.ActorId, source, CapabilityKeys.ProjectCreate, WorkspaceRevision, null, null);
            if (workspace.GrantsVisibilityManagement)
                yield return new(Scope.TenantId, Scope.ActorId, source, CapabilityKeys.ProjectVisibilityManage, WorkspaceRevision, null, null);
        }

        if (Scope.GroupId is { } group && GroupMemberId is { } groupMember && GroupRevision is not null &&
            ProjectCreateRoleTemplate.ForBoundGroup(GroupRole).GrantsCreate)
        {
            yield return new(Scope.TenantId, Scope.ActorId,
                new(ProjectCreateSourceKind.BoundGroupRole, group, groupMember),
                CapabilityKeys.ProjectCreate, GroupRevision, null, null);
        }

        foreach (var grant in Grants)
        {
            if (grant.Key is not (CapabilityKeys.ProjectCreate or CapabilityKeys.ProjectVisibilityManage))
                continue;
            ProjectCreateSource origin;
            switch (grant.ScopeType)
            {
                case CapabilityScopeType.Tenant:
                    origin = new(ProjectCreateSourceKind.TenantGrant, Scope.TenantId, grant.Id);
                    break;
                case CapabilityScopeType.Workspace:
                    origin = new(ProjectCreateSourceKind.WorkspaceGrant, Scope.WorkspaceId, grant.Id);
                    break;
                default:
                    continue;
            }
            yield return new(Scope.TenantId, Scope.ActorId, origin, grant.Key,
                grant.Revision, grant.GrantedAtUtc, grant.ExpiresAtUtc);
        }
    }

    public ApplicationErrorDetail? CheckAgainst(ProjectCreateAuthority initial, ProjectVisibility visibility)
    {
        if (SessionExpiresAtUtc <= ObservedAtUtc)
            return new("AuthenticationRequired", "Authentication is required.");
        if (AccountRevision is null || AccountRevision != initial.AccountRevision)
            return new("TenantMembershipRequired", "An active Tenant membership is required.");
        if (Archived && WorkspaceRevision is not null)
            return new("InvalidStateTransition", "Archived Workspaces are read-only.", Target: "workspace.status");
        if (Scope != initial.Scope || WorkspaceRevision is null || WorkspaceRevision != initial.WorkspaceRevision ||
            WorkspaceMemberId is null || WorkspaceMemberId != initial.WorkspaceMemberId)
            return new("NotFound", "The requested resource was not found.");

        var original = initial.Contributions().Where(c => c.ActiveAt(initial.ObservedAtUtc)).ToHashSet();
        var retained = Contributions().Where(c => c.ActiveAt(ObservedAtUtc) && original.Contains(c)).ToArray();
        bool Retained(string key) => retained.Any(c => c.Capability == key);

        if (!Retained(CapabilityKeys.ProjectCreate))
            return new("CapabilityDenied", "You are not allowed to create projects in this Workspace.", Target: "workspace");
        if (!ProjectCreateRoleTemplate.AllowsSelection(visibility, Retained(CapabilityKeys.ProjectVisibilityManage)))
            return new("CapabilityDenied", "You are not allowed to select a non-default Project visibility.", Target: "body.visibility");
        return null;
    }
}

public interface IProjectCreateCommit
{
    Task<ProjectCreateAuthority> ReadAuthorityAsync(
        ProjectCreateScope scope, bool forCommit, CancellationToken cancellationToken);

    Task<IdempotentCreateResult<Project>> ExecuteProjectAsync(
        CreateIdempotencyContext context,
        Func<CancellationToken, Task<Project>> stageCreation,
        Func<Guid, CancellationToken, Task<Project?>> loadCommittedResource,
        Func<Project, CancellationToken, Task> beforeCommit,
        CancellationToken cancellationToken);
}

public sealed class ProjectCreateRetryException(Exception innerException)
    : Exception("The database aborted Project creation.", innerException);
