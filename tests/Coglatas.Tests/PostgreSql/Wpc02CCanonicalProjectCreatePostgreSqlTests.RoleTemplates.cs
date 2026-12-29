using Coglatas.Application.Projects;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Tests.PostgreSql;

public sealed partial class Wpc02CCanonicalProjectCreatePostgreSqlTests
{
    [PostgreSqlFact]
    [Trait("Category", "PostgreSQLIntegration")]
    public Task RoleTemplateKeepsExplicitGrantAcrossDemotionAndWorkspaceLifecycle() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                var graph = await SeedAuthorityAsync(database, "role", grantProjectCreate: true);
                var actor = graph.DelegatedUserId;
                CapabilityGrant original;
                await using (var seed = CreateTenantContext(database, graph))
                {
                    original = await seed.Set<CapabilityGrant>().SingleAsync(g => g.SubjectUserId == actor);
                }

                // Mutate fixtures directly. Every observation uses a fresh service scope.
                async Task SetState(WorkspaceRole role, WorkspaceStatus status)
                {
                    await using var db = CreateTenantContext(database, graph);
                    var member = await db.WorkspaceMembers.SingleAsync(m =>
                        m.UserId == actor && m.WorkspaceId == graph.WorkspaceId);
                    var workspace = await db.Workspaces.SingleAsync(w => w.Id == graph.WorkspaceId);
                    member.Role = role;
                    workspace.Status = status;
                    await db.SaveChangesAsync();
                }

                async Task CheckActive(WorkspaceRole role)
                {
                    await SetState(role, WorkspaceStatus.Active);
                    var template = ProjectCreateRoleTemplate.ForWorkspace(role);
                    await using var scope = CreateServiceScope(database, graph, actor, SystemRole.NormalUser);
                    var options = await scope.Service.GetCreateOptionsAsync(graph.WorkspaceId);
                    Assert.True(options.IsSuccess, options.Error);
                    Assert.Equal(template.AllowsCreate(null, hasCreateGrant: true), options.Value!.CanCreateUngrouped);
                    Assert.Equal(graph.GroupId, Assert.Single(options.Value.Groups).Id);
                    foreach (var mode in Enum.GetValues<ProjectVisibility>())
                    {
                        var expected = template.AllowsVisibility(mode, hasVisibilityGrant: false);
                        Assert.Equal(expected, options.Value.AllowedVisibilities.Contains(mode));
                    }

                    var restricted = await scope.Service.CreateAsync(graph.WorkspaceId,
                        new CanonicalCreateProjectRequest($"Restricted {role}", Visibility: ProjectVisibility.Restricted),
                        $"wpc02c-restricted-{role}");
                    Assert.Equal(template.AllowsVisibility(ProjectVisibility.Restricted, hasVisibilityGrant: false),
                        restricted.IsSuccess);
                    if (role == WorkspaceRole.Admin)
                    {
                        Assert.True(restricted.IsSuccess, restricted.Error);
                        return;
                    }

                    Assert.Equal("CapabilityDenied", restricted.ErrorDetail?.Code);
                    Assert.Equal("body.visibility", restricted.ErrorDetail?.Target);
                    var normal = await scope.Service.CreateAsync(graph.WorkspaceId,
                        new CanonicalCreateProjectRequest("After demotion"), "wpc02c-after-demotion");
                    Assert.True(normal.IsSuccess, normal.Error);
                    Assert.Equal(ProjectVisibility.MembersOnly, normal.Value!.Visibility);
                }

                await CheckActive(WorkspaceRole.Admin);
                await CheckActive(WorkspaceRole.Member);
                await SetState(WorkspaceRole.Member, WorkspaceStatus.Archived);
                await using (var scope = CreateServiceScope(database, graph, actor, SystemRole.NormalUser))
                {
                    var options = await scope.Service.GetCreateOptionsAsync(graph.WorkspaceId);
                    var create = await scope.Service.CreateAsync(graph.WorkspaceId,
                        new CanonicalCreateProjectRequest("Archived"), "wpc02c-archived-role");
                    Assert.Equal("InvalidStateTransition", options.ErrorDetail?.Code);
                    Assert.Equal("InvalidStateTransition", create.ErrorDetail?.Code);
                    Assert.Equal("workspace.status", create.ErrorDetail?.Target);
                }
                await SetState(WorkspaceRole.Member, WorkspaceStatus.Active);
                await using (var restored = CreateServiceScope(database, graph, actor, SystemRole.NormalUser))
                {
                    var options = await restored.Service.GetCreateOptionsAsync(graph.WorkspaceId);
                    Assert.True(options.IsSuccess, options.Error);
                    Assert.True(options.Value!.CanCreateUngrouped);
                    Assert.Equal([ProjectVisibility.MembersOnly], options.Value.AllowedVisibilities);
                }

                await using var verify = CreateTenantContext(database, graph);
                var grant = await verify.Set<CapabilityGrant>().SingleAsync(g => g.SubjectUserId == actor);
                Assert.Equal(original.Id, grant.Id);
                Assert.Equal(original.VersionNo, grant.VersionNo);
                Assert.Null(grant.RevokedAt);
                Assert.Equal(2, await verify.Projects.CountAsync());
                foreach (var project in await verify.Projects.ToListAsync())
                {
                    Assert.Equal(actor, project.OwnerUserId);
                    var id = project.Id;
                    Assert.Equal(1, await verify.ProjectMembers.CountAsync(m =>
                        m.ProjectId == id && m.UserId == actor && m.Role == ProjectRole.Owner));
                    Assert.Equal(1, await verify.AuditLogs.CountAsync(a =>
                        a.Action == "ProjectCreated" && a.EntityId == id));
                }
                Assert.Equal(2, await verify.IdempotencyRecords.CountAsync(r => r.ResourceType == "Project"));
                Assert.Equal(2, await verify.OutboxEvents.CountAsync(e =>
                    e.EventType == "Security.AuthorizationStateChanged.v1" && e.AggregateId == actor));
            });

    [PostgreSqlFact]
    [Trait("Category", "PostgreSQLIntegration")]
    public Task RoleTemplateGroupAdminMatchesEligibleOptionsAndBoundSubmissionOnly() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                var graph = await SeedAuthorityAsync(database, "group-admin");
                var actor = graph.GroupManagerUserId;
                await using (var seed = CreateTenantContext(database, graph))
                {
                    var member = await seed.GroupMembers.SingleAsync(m =>
                        m.GroupId == graph.GroupId && m.UserId == actor);
                    member.Role = GroupRole.Admin;
                    await seed.SaveChangesAsync();
                }

                var template = ProjectCreateRoleTemplate.ForWorkspace(WorkspaceRole.Member);
                await using var scope = CreateServiceScope(database, graph, actor, SystemRole.NormalUser);
                var options = await scope.Service.GetCreateOptionsAsync(graph.WorkspaceId);
                Assert.True(options.IsSuccess, options.Error);
                Assert.Equal(template.AllowsCreate(null, hasCreateGrant: false), options.Value!.CanCreateUngrouped);
                Assert.Equal(graph.GroupId, Assert.Single(options.Value.Groups).Id);
                Assert.Equal([ProjectVisibility.MembersOnly], options.Value.AllowedVisibilities);

                var root = await scope.Service.CreateAsync(graph.WorkspaceId,
                    new CanonicalCreateProjectRequest("Root"), "wpc02c-admin-root");
                Assert.Equal("CapabilityDenied", root.ErrorDetail?.Code);
                Assert.Equal("workspace", root.ErrorDetail?.Target);
                var visible = await scope.Service.CreateAsync(graph.WorkspaceId,
                    new CanonicalCreateProjectRequest("Visible", GroupId: graph.GroupId,
                        Visibility: ProjectVisibility.WorkspaceVisible), "wpc02c-admin-visible");
                Assert.Equal("CapabilityDenied", visible.ErrorDetail?.Code);
                Assert.Equal("body.visibility", visible.ErrorDetail?.Target);
                var bound = await scope.Service.CreateAsync(graph.WorkspaceId,
                    new CanonicalCreateProjectRequest("Bound", GroupId: graph.GroupId), "wpc02c-admin-bound");
                Assert.Equal(template.AllowsCreate(GroupRole.Admin, hasCreateGrant: false), bound.IsSuccess);
                Assert.True(bound.IsSuccess, bound.Error);
                Assert.Equal(graph.GroupId, bound.Value!.GroupId);
                await using var verify = CreateTenantContext(database, graph);
                Assert.Equal(1, await verify.Projects.CountAsync());
            });
}
