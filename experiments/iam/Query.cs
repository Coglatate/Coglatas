using System.Linq.Expressions;
using Portable;
using Coglatas.Application.Tenancy;
using Ardalis.Specification;
using Ardalis.Specification.EntityFrameworkCore;
using Coglatas.Application.Projects;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Infrastructure.Persistence;
using LinqKit;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Tests.PostgreSql;

public sealed partial class Wpc02CCanonicalProjectCreatePostgreSqlTests
{
    [PostgreSqlFact]
    public Task IamPreviewComparison() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
        {
            var graph = await SeedAuthorityAsync(database, "preview", grantProjectCreate: true);
            var workspace = graph.WorkspaceId;
            var manager = graph.GroupManagerUserId;
            var user = graph.DelegatedUserId;
            await AddWorkspaceCapabilityAsync(database, graph, manager, CapabilityKeys.ProjectCreate);
            async Task Check(Guid actor, Guid? group, bool allowed, string key)
            {
                await using var scope = CreateServiceScope(database, graph, actor, SystemRole.NormalUser);
                var policy = new ProjectOptions(scope.Service);
                var decision = await policy.CheckAsync(new Create(workspace, group, ProjectVisibility.MembersOnly));
                if (allowed) Assert.IsType<Decision.Allowed>(decision);
                else Assert.IsType<Decision.Denied>(decision);
                var result = await scope.Service.CreateAsync(workspace,
                    new CanonicalCreateProjectRequest(key, GroupId: group), key);
                Assert.Equal(allowed, result.IsSuccess);
                if (!allowed) Assert.Equal("CapabilityDenied", result.ErrorDetail?.Code);
            }
            await Check(user, null, true, "preview-before");
            await Check(manager, null, true, "manager-before");
            await using var db = CreateTenantContext(database, graph);
            Assert.Equal(2, await db.Set<CapabilityGrant>()
                .Where(g => g.ScopeId == workspace && g.CapabilityKey == CapabilityKeys.ProjectCreate &&
                    (g.SubjectUserId == user || g.SubjectUserId == manager))
                .ExecuteUpdateAsync(s => s.SetProperty(g => g.RevokedAt, graph.Now)
                    .SetProperty(g => g.VersionNo, g => g.VersionNo + 1)));
            await Check(user, null, false, "preview-after");
            await Check(manager, null, false, "manager-after");
            await Check(manager, graph.GroupId, true, "manager-group");
            Assert.Equal(3, await db.Projects.CountAsync(p => p.WorkspaceId == workspace));
        });

    private sealed class History : Specification<Project>
    {
        public History(IEnumerable<Expression<Func<Project, bool>>> rules)
        {
            foreach (var rule in rules) Query.Where(rule);
        }
    }

    [PostgreSqlFact]
    public Task IamHistoryComparison() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
        {
            var graph = await SeedAuthorityAsync(database, "history");
            var actor = graph.DelegatedUserId;
            await using var db = CreateTenantContext(database, graph);
            var expected = new List<Guid>();
            for (var i = 0; i < 32; i++)
            {
                var project = new Project
                {
                    TenantId = graph.TenantId, WorkspaceId = graph.WorkspaceId,
                    OwnerUserId = graph.OwnerUserId, CreatedByUserId = graph.OwnerUserId,
                    Name = $"History {i / 4:D2}", Slug = $"hist-{i}", VersionNo = 1,
                    Status = i % 5 == 0 ? ProjectStatus.Planning : ProjectStatus.Archived,
                    Visibility = ProjectVisibility.MembersOnly,
                    ActivationState = ProjectActivationState.NeverActivated
                };
                db.Projects.Add(project);
                if (i % 3 == 0) continue;
                db.ProjectMembers.Add(new ProjectMember
                {
                    TenantId = graph.TenantId, ProjectId = project.Id, UserId = actor,
                    Role = i % 2 == 0 ? ProjectRole.Owner : ProjectRole.Viewer, JoinedAt = graph.Now
                });
                if (i % 5 != 0) expected.Add(project.Id);
            }
            var names = db.Projects.Local.ToDictionary(p => p.Id, p => p.Name);
            expected = expected.OrderBy(id => names[id], StringComparer.Ordinal).ThenBy(id => id).ToList();
            await db.SaveChangesAsync();
            db.ChangeTracker.Clear();
            Dictionary<string, IQueryable<Project>> Candidates(AppDbContext context)
            {
                Expression<Func<Project, bool>>[] rules =
                [
                    p => p.DeletedAt == null && p.Status == ProjectStatus.Archived,
                    p => context.Workspaces.Any(w => w.Id == p.WorkspaceId && w.DeletedAt == null &&
                        (w.Status == WorkspaceStatus.Active || w.Status == WorkspaceStatus.Archived)),
                    p => context.WorkspaceMembers.Any(m => m.WorkspaceId == p.WorkspaceId &&
                        m.UserId == actor && m.Status == MembershipStatus.Active),
                    p => p.Members.Any(m => m.UserId == actor)
                ];
                var root = context.Projects.AsNoTracking().Where(p => p.WorkspaceId == graph.WorkspaceId);
                return new Dictionary<string, IQueryable<Project>>
                {
                    ["native"] = rules.Aggregate(root, (q, rule) => q.Where(rule)),
                    ["linqkit"] = root.AsExpandable().Where(rules.Aggregate((a, b) => a.And(b))),
                    ["ardalis"] = SpecificationEvaluator.Default.GetQuery(root, new History(rules))
                };
            }
            var candidates = Candidates(db);
            await using (var other = CreateTenantContext(database, graph with { TenantId = Guid.NewGuid() }))
            {
                foreach (var source in Candidates(other).Values) Assert.False(await source.AnyAsync());
                Assert.Empty((await new ProjectRepository(other).ListVisiblePageAsync(actor,
                    new ProjectListQuery(WorkspaceId: graph.WorkspaceId, Archived: true)))!.Items);
            }
            var repo = new ProjectRepository(db);
            var query = new ProjectListQuery(WorkspaceId: graph.WorkspaceId, Archived: true, PageSize: 5);
            Assert.Null(await repo.ListVisiblePageAsync(actor, query with { Search = "History" }));
            async Task Compare(string stage)
            {
                for (int offset = 0; offset < expected.Count + 5; offset += 5)
                {
                    var page = await repo.ListVisiblePageAsync(actor, query with { Page = offset / 5 + 1 });
                    Assert.Equal(expected.Count, page!.TotalCount);
                    Assert.Equal(expected.Skip(offset).Take(5), page.Items.Select(p => p.Id));
                    foreach (var (name, source) in candidates)
                    {
                        Assert.Equal(expected.Count, await source.CountAsync());
                        var ids = source.OrderBy(p => p.Name).ThenBy(p => p.Id)
                            .Skip(offset).Take(5).Select(p => p.Id);
                        Assert.Equal(page.Items.Select(p => p.Id), await ids.ToListAsync());
                        if (offset != 0) continue;
                        var path = Path.Combine(Environment.GetEnvironmentVariable("IAM_RUN")!, name + "-" + stage);
                        await File.WriteAllTextAsync(path + ".sql", ids.ToQueryString());
                        await db.Database.OpenConnectionAsync();
                        try
                        {
                            await using var command = ids.CreateDbCommand();
                            command.CommandText = "EXPLAIN (FORMAT JSON) " + command.CommandText;
                            await File.WriteAllTextAsync(path + ".json", (string)(await command.ExecuteScalarAsync())!);
                        }
                        finally { await db.Database.CloseConnectionAsync(); }
                    }
                }
            }
            await Compare("initial");
            Assert.True(await db.Projects.CountAsync(p => p.WorkspaceId == graph.WorkspaceId &&
                p.Status == ProjectStatus.Archived) > expected.Count);
            var removed = expected[4];
            await db.ProjectMembers.Where(m => m.ProjectId == removed && m.UserId == actor).ExecuteDeleteAsync();
            expected.Remove(removed);
            await Compare("member");
            await db.WorkspaceMembers.Where(m => m.WorkspaceId == graph.WorkspaceId && m.UserId == actor)
                .ExecuteDeleteAsync();
            expected.Clear();
            await Compare("workspace");
        });
}
