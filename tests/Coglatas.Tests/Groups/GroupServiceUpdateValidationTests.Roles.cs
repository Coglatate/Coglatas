using Coglatas.Application.Groups;
using Coglatas.Application.Workspaces;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Tests.Groups;

public sealed partial class GroupServiceUpdateValidationTests
{
    [PostgreSqlFact]
    [Trait("Category", "PostgreSQLIntegration")]
    public Task GroupRoleMatrixSeparatesParentVisibilityManagementAndCreation() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), VerifyGroupRoleMatrixAsync);

    private static async Task VerifyGroupRoleMatrixAsync(string database)
    {
        await using var fixture = await Fixture.CreateAsync(database);
        var db = fixture.Context;
        var users = new UserRepository(db);
        var workspaces = new WorkspaceRepository(db);
        var groups = new GroupRepository(db);
        var parentAuthorization = new WorkspaceAuthorizationService(users, workspaces);
        var authorization = new GroupAuthorizationService(groups, workspaces, parentAuthorization);
        // Use the real authorization services in place of the update-validation fixture's stub.
        var service = new GroupService(groups, workspaces, users, authorization,
            parentAuthorization, fixture.Actor, new FixedClock(), fixture.Audit, fixture.Unit, fixture.Tenant, fixture.Changes);
        var user = fixture.User.Id;
        var workspace = fixture.Workspace.Id;
        var group = fixture.Subject.Id;
        var now = new FixedClock().UtcNow;
        fixture.NewParent.Status = GroupStatus.Archived;
        db.WorkspaceMembers.Add(new WorkspaceMember
        {
            WorkspaceId = workspace, UserId = user, JoinedAt = now,
            Role = WorkspaceRole.Member, Status = MembershipStatus.Active
        });
        db.GroupMembers.Add(new GroupMember
        {
            GroupId = group, UserId = user, JoinedAt = now, Role = GroupRole.Member
        });
        await db.SaveChangesAsync();

        var cases = 0;
        foreach (var role in Enum.GetValues<WorkspaceRole>())
        foreach (var status in Enum.GetValues<MembershipStatus>())
        foreach (var local in Enum.GetValues<GroupRole>())
        {
            await SetRolesAsync(db, user, workspace, group, role, status, local);
            var visible = status == MembershipStatus.Active;
            var manager = role is WorkspaceRole.Owner or WorkspaceRole.Admin;
            var canManage = visible && (manager || local is GroupRole.Owner or GroupRole.Admin);
            var canCreate = visible && (manager || role == WorkspaceRole.Adviser);
            Assert.Equal(canManage, await authorization.CanManageGroup(user, group));
            Assert.Equal(canCreate, await authorization.CanCreateGroup(user, workspace));
            await AssertGroupProjectionAsync(fixture, service, visible);
            cases++;
        }

        Assert.Equal(75, cases);
        await SetRolesAsync(db, user, workspace, group, WorkspaceRole.Member, MembershipStatus.Active, GroupRole.Owner);
        var request = new CreateGroupRequest(null, "Role matrix", null, GroupType.Team);
        var denied = await service.CreateAsync(workspace, request);
        Assert.False(denied.IsSuccess);
        Assert.Equal("You are not allowed to create groups.", denied.Error);
        Assert.False(await db.Groups.AnyAsync(g => g.Name == request.Name));
        Assert.Empty(fixture.Audit.Entries);
        Assert.Equal(0, fixture.Unit.SaveCalls);

        await SetRolesAsync(db, user, workspace, group, WorkspaceRole.Adviser, MembershipStatus.Active, GroupRole.Member);
        var created = await service.CreateAsync(workspace, request);
        Assert.True(created.IsSuccess, created.Error);
        Assert.NotNull(created.Value);
        var id = created.Value.Id;
        Assert.Equal(workspace, await db.Groups.Where(g => g.Id == id).Select(g => g.WorkspaceId).SingleAsync());
        var owner = await db.GroupMembers.AsNoTracking().SingleAsync(m => m.GroupId == id);
        Assert.Equal(user, owner.UserId);
        Assert.Equal(GroupRole.Owner, owner.Role);
        Assert.Equal("GroupCreated", Assert.Single(fixture.Audit.Entries).Action);
        Assert.Equal(1, fixture.Unit.SaveCalls);
    }

    private static async Task SetRolesAsync(AppDbContext db, Guid user, Guid workspace, Guid group,
        WorkspaceRole role, MembershipStatus status, GroupRole local)
    {
        var parent = await db.WorkspaceMembers.SingleAsync(m => m.UserId == user && m.WorkspaceId == workspace);
        parent.Role = role;
        parent.Status = status;
        var member = await db.GroupMembers.SingleAsync(m => m.UserId == user && m.GroupId == group);
        member.Role = local;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
    }

    private static async Task AssertGroupProjectionAsync(Fixture fixture, GroupService service, bool visible)
    {
        var detail = await service.GetAsync(fixture.Subject.Id);
        if (!visible)
        {
            Assert.False(detail.IsSuccess);
            Assert.Null(detail.Value);
            Assert.Equal("Group not found.", detail.Error);
            await AssertWorkspaceGroupsHiddenAsync(service, fixture.Workspace.Id);
            return;
        }

        Assert.True(detail.IsSuccess, detail.Error);
        Assert.Equal(fixture.Subject.Id, detail.Value?.Id);
        var page = await service.ListByWorkspaceAsync(fixture.Workspace.Id);
        Assert.True(page.IsSuccess, page.Error);
        Assert.NotNull(page.Value);
        // Fixture contains a second Workspace and an archived sibling.
        Guid[] expected = [fixture.Subject.ParentGroupId!.Value, fixture.Subject.Id];
        Assert.Equal(expected.Order(), page.Value.Select(row => row.Id).Order());
        Assert.All(page.Value, row => Assert.Equal(fixture.Workspace.Id, row.WorkspaceId));
    }
}
