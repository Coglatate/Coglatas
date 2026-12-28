using System.Diagnostics;
using System.Text.Json;
using Coglatas.Application.Projects;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Tests.PostgreSql;

public sealed partial class Wpc02CCanonicalProjectCreatePostgreSqlTests
{
    [PostgreSqlFact]
    public Task IamProjectPages() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
        {
            var samples = new List<object>();
            foreach (var n in new[] { 100, 1000 })
            foreach (var step in new[] { 2, 31 })
            {
                var graph = await SeedAuthorityAsync(database, "pages");
                var actor = graph.DelegatedUserId;
                await using var db = CreateTenantContext(database, graph);
                var expected = new List<Guid>();
                for (var i = 1; i <= n; i++)
                {
                    var project = new Project
                    {
                        TenantId = graph.TenantId, WorkspaceId = graph.WorkspaceId,
                        OwnerUserId = graph.OwnerUserId, CreatedByUserId = graph.OwnerUserId,
                        Name = $"Plan {i:D5}", Slug = $"plan-{i}", VersionNo = 1,
                        Status = ProjectStatus.Planning, Visibility = ProjectVisibility.MembersOnly,
                        ActivationState = ProjectActivationState.NeverActivated
                    };
                    db.Projects.Add(project);
                    if (i % step != 0) continue;
                    expected.Add(project.Id);
                    db.ProjectMembers.Add(new ProjectMember
                    {
                        TenantId = graph.TenantId, ProjectId = project.Id, UserId = actor,
                        Role = ProjectRole.Owner, JoinedAt = graph.Now
                    });
                }
                await db.SaveChangesAsync();
                db.ChangeTracker.Clear();
                var repo = new ProjectRepository(db);
                var query = new ProjectListQuery(WorkspaceId: graph.WorkspaceId, PageSize: 10);
                Assert.Null(await repo.ListVisiblePageAsync(actor, query with { Search = "Plan" }));
                var empty = await repo.ListVisiblePageAsync(actor, query with { WorkspaceId = Guid.NewGuid() });
                Assert.Equal(0, empty!.TotalCount);
                var times = new List<double>();
                var pages = (expected.Count + 9) / 10;
                for (var i = -1; i < Math.Max(40, pages + 1); i++)
                {
                    var offset = Math.Max(i, 0) % (pages + 1);
                    var start = Stopwatch.GetTimestamp();
                    var page = await repo.ListVisiblePageAsync(actor, query with { Page = offset + 1 });
                    if (i >= 0) times.Add(Stopwatch.GetElapsedTime(start).TotalMilliseconds);
                    Assert.Equal(expected.Count, page!.TotalCount);
                    Assert.Equal(expected.Skip(10 * offset).Take(10), page.Items.Select(p => p.Id));
                }
                var removed = expected[Math.Min(10, expected.Count - 1)];
                await db.ProjectMembers.Where(m => m.ProjectId == removed && m.UserId == actor).ExecuteDeleteAsync();
                expected.Remove(removed);
                var next = await repo.ListVisiblePageAsync(actor, query with { Page = pages > 1 ? 2 : 1 });
                Assert.Equal(expected.Count, next!.TotalCount);
                Assert.Equal(expected.Skip(pages > 1 ? 10 : 0).Take(10), next.Items.Select(p => p.Id));
                times.Sort();
                samples.Add(new { n, step, samples = times.Count,
                    ms = new[] { .5, .95, .99 }.Select(p => times[(int)(p * times.Count)]) });
            }
            await File.WriteAllTextAsync(Path.Combine(Environment.GetEnvironmentVariable("IAM_RUN")!,
                "pages.json"), JsonSerializer.Serialize(samples));
        });
}
