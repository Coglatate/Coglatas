using Coglatas.Application.Common;
using Coglatas.Domain.Enums;

namespace Coglatas.Application.Projects;

// WPC-DEC-031. Callers validate the actor, membership, target
// and grant scopes first. Never persist these contributions as direct grants.
public readonly record struct ProjectCreateRoleTemplate(bool GrantsCreate, bool GrantsVisibilityManagement)
{
    public static ProjectCreateRoleTemplate ForWorkspace(WorkspaceRole? role) =>
        role?.CanManage() == true ? new(true, true) : default;

    // Only the active Group bound to this submission can contribute.
    public static ProjectCreateRoleTemplate ForBoundGroup(GroupRole? role) =>
        role?.CanManage() == true ? new(true, false) : default;

    public bool AllowsCreate(GroupRole? boundGroupRole, bool hasCreateGrant) =>
        GrantsCreate || ForBoundGroup(boundGroupRole).GrantsCreate || hasCreateGrant;

    public bool AllowsVisibility(ProjectVisibility visibility, bool hasVisibilityGrant) =>
        AllowsSelection(visibility, GrantsVisibilityManagement || hasVisibilityGrant);

    internal static bool AllowsSelection(ProjectVisibility visibility, bool managesVisibility) => visibility switch
    {
        ProjectVisibility.MembersOnly => true,
        ProjectVisibility.WorkspaceVisible or ProjectVisibility.Restricted =>
            managesVisibility,
        _ => false
    };
}
