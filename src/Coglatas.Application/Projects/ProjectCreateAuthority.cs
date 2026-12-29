using Coglatas.Application.Common;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Tenancy;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;

namespace Coglatas.Application.Projects;

public sealed record ProjectCreateScope(Guid TenantId, Guid ActorId, Guid? SessionId, Guid WorkspaceId, Guid? GroupId);

public sealed record ProjectCreateGrant(
    string Key, Guid Id, string Revision, DateTimeOffset GrantedAtUtc, DateTimeOffset? ExpiresAtUtc)
{
    public bool ActiveAt(DateTimeOffset instantUtc) =>
        GrantedAtUtc <= instantUtc && (ExpiresAtUtc is null || instantUtc < ExpiresAtUtc);
}

// Revisions are opaque, short-lived observations for this command only.
public sealed record ProjectCreateAuthority(
    string? AccountRevision, string? WorkspaceRevision, bool Archived,
    bool WorkspaceManager, string? GroupManagerRevision,
    DateTimeOffset? SessionExpiresAtUtc, IReadOnlyList<ProjectCreateGrant> Grants,
    DateTimeOffset ObservedAtUtc)
{
    public ApplicationErrorDetail? CheckAgainst(ProjectCreateAuthority initial, ProjectVisibility visibility)
    {
        if (SessionExpiresAtUtc <= ObservedAtUtc)
            return new("AuthenticationRequired", "Authentication is required.");
        if (AccountRevision is null || AccountRevision != initial.AccountRevision)
            return new("TenantMembershipRequired", "An active Tenant membership is required.");
        if (Archived && WorkspaceRevision is not null)
            return new("InvalidStateTransition", "Archived Workspaces are read-only.", Target: "workspace.status");
        if (WorkspaceRevision is null || WorkspaceRevision != initial.WorkspaceRevision)
            return new("NotFound", "The requested resource was not found.");

        bool Retained(string key) => Grants.Any(grant => grant.Key == key &&
            grant.ActiveAt(ObservedAtUtc) && grant.ActiveAt(initial.ObservedAtUtc) && initial.Grants.Contains(grant));

        var governance = WorkspaceManager && initial.WorkspaceManager;
        var managesGroup = GroupManagerRevision is not null && GroupManagerRevision == initial.GroupManagerRevision;
        if (!governance && !managesGroup && !Retained(CapabilityKeys.ProjectCreate))
            return new("CapabilityDenied", "You are not allowed to create projects in this Workspace.", Target: "workspace");
        if (!governance && visibility != ProjectVisibility.MembersOnly && !Retained(CapabilityKeys.ProjectVisibilityManage))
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
