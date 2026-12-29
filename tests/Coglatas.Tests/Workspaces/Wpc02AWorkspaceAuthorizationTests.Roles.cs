using Coglatas.Domain.Enums;

namespace Coglatas.Tests.Workspaces;

public sealed partial class Wpc02AWorkspaceAuthorizationTests
{
    [Fact]
    public async Task WorkspaceRoleMatrixSeparatesOperationalGovernanceAndRestoreAuthority()
    {
        var cases = 0;
        foreach (var (status, softDeleted) in new[]
                 {
                     (WorkspaceStatus.Active, false), (WorkspaceStatus.Archived, false),
                     (WorkspaceStatus.Deleted, false), (WorkspaceStatus.Active, true)
                 })
        foreach (var systemRole in new[] { SystemRole.NormalUser, SystemRole.PlatformOperator, SystemRole.PlatformAdmin })
        foreach (var (role, membership) in WorkspaceAssignments())
        {
            var fixture = Fixture.Create(status);
            var workspace = fixture.Workspace;
            if (softDeleted) workspace.MarkDeleted(DateTimeOffset.UnixEpoch);
            var actor = fixture.AddUser(systemRole);
            if (role.HasValue) fixture.AddMember(actor.Id, role.Value, membership);

            // Independent decision table. Historical access has no platform shortcut.
            var current = role.HasValue && membership == MembershipStatus.Active;
            var manager = current && role is WorkspaceRole.Admin or WorkspaceRole.Owner;
            var contributor = current && role is WorkspaceRole.Owner or WorkspaceRole.Admin
                or WorkspaceRole.Adviser or WorkspaceRole.Member;
            var active = status == WorkspaceStatus.Active && !softDeleted;
            var history = status == WorkspaceStatus.Archived && !softDeleted;
            var platform = active && systemRole == SystemRole.PlatformAdmin;
            var policy = fixture.Authorization;
            Assert.Equal(platform || ((active || history) && current),
                await policy.CanViewWorkspace(actor.Id, workspace.Id));
            Assert.Equal(platform || (active && manager),
                await policy.CanManageWorkspace(actor.Id, workspace.Id));
            Assert.Equal(platform || ((active || history) && manager),
                await policy.CanGovernWorkspace(actor.Id, workspace.Id));
            Assert.Equal(platform || (active && contributor),
                await policy.CanContributeWorkspace(actor.Id, workspace.Id));
            Assert.Equal(history && current && role == WorkspaceRole.Owner,
                await policy.CanRestoreWorkspace(actor.Id, workspace.Id));
            cases++;
        }

        Assert.Equal(192, cases);
    }

    private static IEnumerable<(WorkspaceRole? Role, MembershipStatus Status)> WorkspaceAssignments()
    {
        yield return (null, MembershipStatus.Pending);
        foreach (var role in Enum.GetValues<WorkspaceRole>())
        foreach (var status in Enum.GetValues<MembershipStatus>())
            yield return (role, status);
    }
}
