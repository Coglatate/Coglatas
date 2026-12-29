using Coglatas.Application.Projects;
using Coglatas.Application.Tenancy;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Tests.PostgreSql;

public sealed partial class Wpc02CCanonicalProjectCreatePostgreSqlTests
{
    [PostgreSqlFact]
    [Trait("Category", "PostgreSQLIntegration")]
    public Task FixedRoleRejectsNoncanonicalManagerStringsInTheAuthoritySnapshot() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                var graph = await SeedAuthorityAsync(database, "role-format");
                await using var db = CreateTenantContext(database, graph);
                var reader = new EfCreateIdempotencyCoordinator(db);
                var scope = new ProjectCreateScope(graph.TenantId, graph.GroupManagerUserId, null,
                    graph.WorkspaceId, graph.GroupId);
                var original = await reader.ReadAuthorityAsync(scope, false, default);
                Assert.Null(original.CheckAgainst(original, ProjectVisibility.MembersOnly));
                Assert.Equal(1, await db.Database.ExecuteSqlAsync($"""
                    UPDATE workspace_members SET "Role"=' Admin '
                    WHERE "WorkspaceId"={graph.WorkspaceId} AND "UserId"={scope.ActorId}
                    """));
                Assert.Equal(1, await db.Database.ExecuteSqlAsync($"""
                    UPDATE group_members SET "Role"='Owner, Owner'
                    WHERE "GroupId"={graph.GroupId} AND "UserId"={scope.ActorId}
                    """));
                var malformed = await reader.ReadAuthorityAsync(scope, false, default);
                Assert.Empty(malformed.Contributions());
                Assert.Equal("CapabilityDenied", malformed.CheckAgainst(malformed, ProjectVisibility.MembersOnly)?.Code);
            });

    [PostgreSqlFact]
    [Trait("Category", "PostgreSQLIntegration")]
    public Task FixedRoleMatrixExecutesEverySubmissionAndChecksPersistedEffects() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                var graph = await SeedAuthorityAsync(database, "matrix");
                var actor = graph.GroupManagerUserId;
                await using var db = CreateTenantContext(database, graph);
                var member = await db.WorkspaceMembers.SingleAsync(m => m.UserId == actor);
                var groupMember = await db.GroupMembers.SingleAsync(m => m.UserId == actor);
                var slots = new List<CapabilityGrant>();
                foreach (var key in new[] { CapabilityKeys.ProjectCreate, CapabilityKeys.ProjectVisibilityManage })
                foreach (var tenant in new[] { true, false })
                {
                    var grant = NewWorkspaceGrant(graph.TenantId, graph.WorkspaceId, actor, graph.OwnerUserId, key, graph.Now);
                    if (tenant)
                    {
                        grant.ScopeType = CapabilityScopeType.Tenant;
                        grant.ScopeId = graph.TenantId;
                    }
                    slots.Add(grant);
                }
                db.AddRange(slots);

                var accepted = new HashSet<Guid>();
                var submissions = 0;
                GroupRole?[] targets = [null, GroupRole.Admin, GroupRole.Member];
                foreach (var role in Enum.GetValues<WorkspaceRole>())
                foreach (var target in targets)
                foreach (var mask in Enumerable.Range(0, 16))
                {
                    member.Role = role;
                    groupMember.Role = target ?? GroupRole.Owner;
                    for (var i = 0; i < slots.Count; i++)
                    {
                        slots[i].RevokedAt = (mask & (1 << i)) == 0 ? graph.Now : null;
                        slots[i].VersionNo++;
                    }
                    await db.SaveChangesAsync();

                    // Independent WPC decision table. Even a Group Owner cannot use an unbound Group.
                    var manager = role is WorkspaceRole.Admin or WorkspaceRole.Owner;
                    var root = manager || (mask & 3) != 0;
                    var create = root || target == GroupRole.Admin;
                    var visibility = manager || (mask & 12) != 0;
                    Guid? group = target.HasValue ? graph.GroupId : null;
                    foreach (var mode in Enum.GetValues<ProjectVisibility>())
                    {
                        var denial = !create ? "workspace" :
                            mode != ProjectVisibility.MembersOnly && !visibility ? "body.visibility" : null;
                        var title = $"Matrix {++submissions}";
                        await using var scope = CreateServiceScope(database, graph, actor, SystemRole.NormalUser);
                        var result = await scope.Service.CreateAsync(graph.WorkspaceId,
                            new CanonicalCreateProjectRequest(title, GroupId: group, Visibility: mode),
                            $"wpc02c-matrix-{submissions}");
                        Assert.Equal(denial is null, result.IsSuccess);
                        Assert.Equal(denial is null ? null : "CapabilityDenied", result.ErrorDetail?.Code);
                        Assert.Equal(denial, result.ErrorDetail?.Target);
                        if (denial is not null) continue;
                        Assert.True(accepted.Add(result.Value!.Id));
                        Assert.Equal(mode, result.Value.Visibility);
                        Assert.Equal(group, result.Value.GroupId);
                        Assert.Equal(actor, result.Value.OwnerUserId);
                    }
                }

                Assert.Equal(720, submissions);
                Assert.Equal(588, accepted.Count);
                Assert.Equal(132, submissions - accepted.Count);
                Assert.Equal(accepted.Order(), (await db.Projects.Select(p => p.Id).ToListAsync()).Order());
                Assert.Equal(accepted.Order(), (await db.ProjectMembers.Where(m => m.UserId == actor &&
                    m.Role == ProjectRole.Owner).Select(m => m.ProjectId).ToListAsync()).Order());
                Assert.Equal(588, await db.IdempotencyRecords.CountAsync(r => r.ResourceType == "Project"));
                Assert.Equal(588, await db.AuditLogs.CountAsync(a => a.Action == "ProjectCreated"));
                Assert.Equal(588, await db.OutboxEvents.CountAsync(e =>
                    e.EventType == "Security.AuthorizationStateChanged.v1" && e.AggregateId == actor));
                Assert.Equal(4, await db.Set<CapabilityGrant>().CountAsync());
            });

    [PostgreSqlFact]
    [Trait("Category", "PostgreSQLIntegration")]
    public Task FixedRoleSourcesKeepDistinctScopesAndRequireContinuousMembership() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                var graph = await SeedAuthorityAsync(database, "sources", grantProjectCreate: true);
                var actor = graph.DelegatedUserId;
                await using var db = CreateTenantContext(database, graph);
                var member = await db.WorkspaceMembers.SingleAsync(m => m.UserId == actor);
                member.Role = WorkspaceRole.Owner;
                var grant = NewWorkspaceGrant(graph.TenantId, graph.WorkspaceId, actor,
                    graph.OwnerUserId, CapabilityKeys.ProjectCreate, graph.Now);
                grant.ScopeType = CapabilityScopeType.Tenant;
                grant.ScopeId = graph.TenantId;
                db.Add(grant);
                await db.SaveChangesAsync();

                var reader = new EfCreateIdempotencyCoordinator(db);
                var scope = new ProjectCreateScope(graph.TenantId, actor, null, graph.WorkspaceId, null);
                var initial = await reader.ReadAuthorityAsync(scope, false, default);
                var create = initial.Contributions().Where(c => c.Capability == CapabilityKeys.ProjectCreate).ToList();
                Assert.Equal(3, create.Count);
                Assert.All(create, c => Assert.Equal(actor, c.SubjectId));
                Assert.Contains(create, c => c.Origin == new ProjectCreateSource(
                    ProjectCreateSourceKind.TenantGrant, graph.TenantId, grant.Id));
                Assert.Contains(create, c => c.Origin == new ProjectCreateSource(
                    ProjectCreateSourceKind.WorkspaceRole, graph.WorkspaceId, member.Id));
                Assert.Contains(create, c => c.Origin.Kind == ProjectCreateSourceKind.WorkspaceGrant &&
                    c.Origin.ScopeId == graph.WorkspaceId && c.Origin.AssignmentId != grant.Id);
                member.Status = MembershipStatus.Suspended;
                await db.SaveChangesAsync();
                var lost = await reader.ReadAuthorityAsync(scope, false, default);
                Assert.Equal("NotFound", lost.CheckAgainst(initial, ProjectVisibility.MembersOnly)?.Code);
                member.Status = MembershipStatus.Active;
                await db.SaveChangesAsync();
                var restored = await reader.ReadAuthorityAsync(scope, false, default);
                Assert.Equal("NotFound", restored.CheckAgainst(initial, ProjectVisibility.MembersOnly)?.Code);
                Assert.Null(restored.CheckAgainst(restored, ProjectVisibility.Restricted));
            });
}
