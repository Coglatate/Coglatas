using Coglatas.Application.Common;
using Coglatas.Application.Projects;
using Coglatas.Application.Tenancy;
using Coglatas.Domain.Enums;

namespace Coglatas.Tests.Projects;

[Trait("Scope", "WPC02C")]
public sealed class Wpc02CCanonicalProjectCreateRoleTemplateTests
{
    private static readonly DateTimeOffset Now = DateTimeOffset.UnixEpoch;

    private static readonly ProjectCreateScope Scope = new(Guid.NewGuid(), Guid.NewGuid(), null, Guid.NewGuid(), Guid.NewGuid());
    private static readonly Guid Member = Guid.NewGuid();
    private static readonly Guid GroupMember = Guid.NewGuid();

    [Fact]
    public void FixedRoleHistoriesRequireAnUninterruptedPathForEachRequestedCapability()
    {
        var slots = new[]
        {
            Grant(CapabilityKeys.ProjectCreate) with { ScopeType = CapabilityScopeType.Tenant },
            Grant(CapabilityKeys.ProjectCreate),
            Grant(CapabilityKeys.ProjectVisibilityManage) with { ScopeType = CapabilityScopeType.Tenant },
            Grant(CapabilityKeys.ProjectVisibilityManage)
        };
        var checkedHistories = 0;
        foreach (var before in Enumerable.Range(0, 16))
        foreach (var after in Enumerable.Range(0, 16))
        foreach (var replaced in Enumerable.Range(0, 16))
        {
            var initial = new ProjectCreateAuthority("a", "w", false, Scope, Member, WorkspaceRole.Member,
                null, null, null, null, [.. slots.Where((_, i) => (before & (1 << i)) != 0)], Now);
            var final = initial with
            {
                Grants = [.. slots.Select((g, i) => (replaced & (1 << i)) == 0 ? g : g with { Revision = "v2" })
                    .Where((_, i) => (after & (1 << i)) != 0)],
                ObservedAtUtc = Now.AddMinutes(1)
            };
            // The oracle has no access to record equality, role templates or the contribution iterator.
            var continuous = before & after & ~replaced;
            var missingCreate = (continuous & 3) == 0;
            var missingVisibility = (continuous & 12) == 0;
            Assert.Equal(missingCreate ? "workspace" : null,
                final.CheckAgainst(initial, ProjectVisibility.MembersOnly)?.Target);
            Assert.Equal(missingCreate ? "workspace" : missingVisibility ? "body.visibility" : null,
                final.CheckAgainst(initial, ProjectVisibility.Restricted)?.Target);
            checkedHistories++;
        }
        Assert.Equal(4096, checkedHistories);
    }

    [Fact]
    public void PendingAuthorityCannotMoveBetweenScopesSubjectsOrSlots()
    {
        var grant = Grant(CapabilityKeys.ProjectCreate);
        var initial = new ProjectCreateAuthority("a", "w", false, Scope, Member, WorkspaceRole.Member,
            null, null, null, null, [grant], Now);
        foreach (var changed in new[]
        {
            Scope with { TenantId = Guid.NewGuid() },
            Scope with { ActorId = Guid.NewGuid() },
            Scope with { WorkspaceId = Guid.NewGuid() },
            Scope with { GroupId = Guid.NewGuid() },
            Scope with { SessionId = Guid.NewGuid() }
        })
        {
            var moved = initial with { Scope = changed };
            Assert.Equal("NotFound", moved.CheckAgainst(initial, ProjectVisibility.MembersOnly)?.Code);
        }

        foreach (var changed in new[]
        {
            grant with { Id = Guid.NewGuid() },
            grant with { ScopeType = CapabilityScopeType.Tenant },
            grant with { ScopeType = (CapabilityScopeType)999 },
            grant with { Key = CapabilityKeys.ProjectVisibilityManage },
            grant with { GrantedAtUtc = Now.AddSeconds(1) }
        })
        {
            var moved = initial with { Grants = [changed], ObservedAtUtc = Now.AddMinutes(1) };
            Assert.Equal("CapabilityDenied", moved.CheckAgainst(initial, ProjectVisibility.MembersOnly)?.Code);
        }
    }

    [Fact]
    public void OnlyEnumeratedRolesContributeWithinTheirOwnScope()
    {
        WorkspaceRole?[] workspaceRoles = [null, WorkspaceRole.Adviser, WorkspaceRole.Member,
            WorkspaceRole.ReadOnly, (WorkspaceRole)999];
        GroupRole?[] groupRoles = [null, GroupRole.Adviser, GroupRole.Member, GroupRole.ReadOnly, (GroupRole)999];
        foreach (var role in workspaceRoles)
            Assert.Equal(default(ProjectCreateRoleTemplate), ProjectCreateRoleTemplate.ForWorkspace(role));
        foreach (var role in groupRoles)
            Assert.Equal(default(ProjectCreateRoleTemplate), ProjectCreateRoleTemplate.ForBoundGroup(role));
        foreach (var role in new[] { WorkspaceRole.Owner, WorkspaceRole.Admin })
            Assert.Equal(new ProjectCreateRoleTemplate(true, true), ProjectCreateRoleTemplate.ForWorkspace(role));
        foreach (var role in new[] { GroupRole.Owner, GroupRole.Admin })
            Assert.Equal(new ProjectCreateRoleTemplate(true, false), ProjectCreateRoleTemplate.ForBoundGroup(role));
        Assert.False(ProjectCreateRoleTemplate.ForWorkspace(WorkspaceRole.Owner)
            .AllowsVisibility((ProjectVisibility)999, hasVisibilityGrant: true));
    }

    [Fact]
    public void StableFactsMatchIncumbentAndIndependentCreationTable()
    {
        GroupRole?[] targets = [null, GroupRole.Admin, GroupRole.Member];
        var count = 0;
        var allowed = 0;
        foreach (var role in Enum.GetValues<WorkspaceRole>())
        foreach (var group in targets)
        foreach (var create in Slots(CapabilityKeys.ProjectCreate))
        foreach (var visibility in Slots(CapabilityKeys.ProjectVisibilityManage))
        foreach (var mode in Enum.GetValues<ProjectVisibility>())
        {
            var manager = role is WorkspaceRole.Owner or WorkspaceRole.Admin;
            var canCreate = manager || group == GroupRole.Admin || create.Length > 0;
            var canSelect = manager || mode == ProjectVisibility.MembersOnly || visibility.Length > 0;
            var expected = !canCreate ? "workspace" : !canSelect ? "body.visibility" : null;

            var template = ProjectCreateRoleTemplate.ForWorkspace(role);
            Assert.Equal(canCreate, template.AllowsCreate(group, create.Length > 0));
            Assert.Equal(canSelect, template.AllowsVisibility(mode, visibility.Length > 0));

            var incumbent = role.CanManage() || group?.CanManage() == true || create.Length > 0;
            Assert.Equal(canCreate, incumbent);
            Assert.Equal(canSelect, role.CanManage() || mode == ProjectVisibility.MembersOnly || visibility.Length > 0);
            var facts = new ProjectCreateAuthority("account", "workspace", false,
                group.HasValue ? Scope : Scope with { GroupId = null }, Member, role, GroupMember, group,
                group.HasValue ? "group" : null, null, [.. create, .. visibility], Now);
            var result = facts.CheckAgainst(facts, mode);
            Assert.Equal(expected, result?.Target);
            Assert.Equal(expected is null ? null : "CapabilityDenied", result?.Code);
            if (result is null)
                allowed++;
            count++;
        }

        Assert.Equal(720, count);
        Assert.Equal(588, allowed);
    }

    [Fact]
    public void RetainedSourcesSurviveIndependentlyButReplacementCannotFinishAnEarlierRequest()
    {
        var tenant = Grant(CapabilityKeys.ProjectCreate) with { ScopeType = CapabilityScopeType.Tenant };
        var workspace = Grant(CapabilityKeys.ProjectCreate);
        var facts = new ProjectCreateAuthority("account", "membership-v1", false, Scope, Member, WorkspaceRole.Member,
            GroupMember, null, null, null, [workspace], Now);
        var member = Map(facts, WorkspaceRole.Member, null);
        var both = member with { Grants = [tenant, workspace] };
        var revoked = member with { Grants = [] };
        var reissued = member with { Grants = [workspace with { Revision = "v2" }] };
        var replacement = member with { Grants = [tenant] };
        const ProjectVisibility mode = ProjectVisibility.MembersOnly;

        Assert.Null(member.CheckAgainst(member, mode));
        Assert.Null(member.CheckAgainst(both, mode));
        Assert.Null(replacement.CheckAgainst(both, mode));
        Assert.Equal("CapabilityDenied", revoked.CheckAgainst(member, mode)?.Code);
        Assert.Equal("CapabilityDenied", reissued.CheckAgainst(member, mode)?.Code);
        Assert.Equal("CapabilityDenied", replacement.CheckAgainst(member, mode)?.Code);
        Assert.Null(reissued.CheckAgainst(reissued, mode));

        var admin = Map(member, WorkspaceRole.Admin, null);
        var noGrant = admin with { Grants = [] };
        Assert.Null(noGrant.CheckAgainst(admin, ProjectVisibility.Restricted));
        var demoted = Map(admin with { WorkspaceRevision = "membership-v2" }, WorkspaceRole.Member, null);
        Assert.Equal("NotFound", demoted.CheckAgainst(admin, mode)?.Code);
        Assert.Null(demoted.CheckAgainst(demoted, mode));
        Assert.Equal("body.visibility", demoted.CheckAgainst(demoted, ProjectVisibility.Restricted)?.Target);

        var grouped = Map(revoked with { GroupRevision = "g1" }, WorkspaceRole.Member, GroupRole.Admin);
        Assert.Null(grouped.CheckAgainst(grouped, mode));
        var changed = grouped with { GroupRevision = "g2" };
        Assert.Equal("CapabilityDenied", changed.CheckAgainst(grouped, mode)?.Code);
        Assert.Equal("CapabilityDenied", grouped.CheckAgainst(revoked, mode)?.Code);
    }

    [Fact]
    public void VisibilityNeedsItsOwnContinuousSourceEvenIfCreationIsRetained()
    {
        var create = Grant(CapabilityKeys.ProjectCreate);
        var visibility = Grant(CapabilityKeys.ProjectVisibilityManage);
        var facts = new ProjectCreateAuthority("account", "workspace", false, Scope, Member, WorkspaceRole.Member,
            GroupMember, null, null, null, [create, visibility], Now);
        var initial = Map(facts, WorkspaceRole.Member, null);
        var replaced = initial with { Grants = [create, visibility with { Revision = "v2" }] };
        Assert.Equal("body.visibility", replaced.CheckAgainst(initial, ProjectVisibility.Restricted)?.Target);
        Assert.Null(replaced.CheckAgainst(initial, ProjectVisibility.MembersOnly));
        Assert.Null(replaced.CheckAgainst(replaced, ProjectVisibility.Restricted));
    }

    private static ProjectCreateAuthority Map(ProjectCreateAuthority facts, WorkspaceRole role, GroupRole? group) =>
        facts with { WorkspaceRole = role, GroupRole = group };

    // Two independently validated slots. SQL scope filtering precedes this layer.
    private static IEnumerable<ProjectCreateGrant[]> Slots(string key)
    {
        var tenant = Grant(key) with { ScopeType = CapabilityScopeType.Tenant };
        var workspace = Grant(key);
        yield return [];
        yield return [tenant];
        yield return [workspace];
        yield return [tenant, workspace];
    }

    private static ProjectCreateGrant Grant(string key) => new(key, Guid.NewGuid(), "v1", Now, null, CapabilityScopeType.Workspace);
}
