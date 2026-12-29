using Coglatas.Domain.Enums;

namespace Coglatas.Application.Projects;

// WPC-DEC-031 comparison only. Callers validate the actor, membership, target
// and grant scopes first. Never persist these contributions as direct grants.
public readonly record struct ProjectCreateRoleTemplate(bool GrantsCreate, bool GrantsVisibilityManagement)
{
    public static ProjectCreateRoleTemplate ForWorkspace(WorkspaceRole? role) => role switch
    {
        WorkspaceRole.Owner or WorkspaceRole.Admin => new(true, true),
        _ => default
    };

    // Only the active Group bound to this submission can contribute.
    public static ProjectCreateRoleTemplate ForBoundGroup(GroupRole? role) => role switch
    {
        GroupRole.Owner or GroupRole.Admin => new(true, false),
        _ => default
    };

    public bool AllowsCreate(GroupRole? boundGroupRole, bool hasCreateGrant) =>
        GrantsCreate || ForBoundGroup(boundGroupRole).GrantsCreate || hasCreateGrant;

    public bool AllowsVisibility(ProjectVisibility visibility, bool hasVisibilityGrant) => visibility switch
    {
        ProjectVisibility.MembersOnly => true,
        ProjectVisibility.WorkspaceVisible or ProjectVisibility.Restricted =>
            GrantsVisibilityManagement || hasVisibilityGrant,
        _ => false
    };
}
