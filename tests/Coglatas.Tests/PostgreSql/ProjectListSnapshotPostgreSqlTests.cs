using System.Data;
using System.Data.Common;
using System.Net;
using Coglatas.Application.Common.Tenancy;
using Coglatas.Application.Projects;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;

namespace Coglatas.Tests.PostgreSql;

internal sealed class ProjectListBarrier : DbCommandInterceptor
{
    public Func<Task>? BeforeSnapshot { get; set; }
    public Func<Task>? AfterProjectRead { get; set; }
    public int ProjectReads { get; private set; }

    public override async ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
        DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result,
        CancellationToken cancellationToken = default)
    {
        if (BeforeSnapshot is { } change && command.Transaction?.IsolationLevel == IsolationLevel.RepeatableRead)
        {
            BeforeSnapshot = null;
            await change();
        }
        return result;
    }

    public override async ValueTask<DbDataReader> ReaderExecutedAsync(
        DbCommand command, CommandExecutedEventData eventData, DbDataReader result,
        CancellationToken cancellationToken = default)
    {
        if (!command.CommandText.Contains("FROM projects AS", StringComparison.Ordinal)) return result;
        ProjectReads++;
        if (AfterProjectRead is { } change)
        {
            AfterProjectRead = null;
            await change();
        }
        return result;
    }
}

public sealed partial class TaskV1Pr05KanbanHostedHttpTests
{
    [PostgreSqlFact]
    [Trait("Category", "PostgreSQLIntegration")]
    public Task ProjectListSnapshotKeepsRowsAndPermissionsTogetherUntilTheNextRequest() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
        {
            var barrier = new ProjectListBarrier();
            await using var app = await KanbanHostedTestApp.CreateAsync(database, services =>
                services.ConfigureDbContext<AppDbContext>(options => options.AddInterceptors(barrier)));
            await VerifySnapshotAsync(app, barrier);
        });

    [PostgreSqlFact]
    [Trait("Category", "PostgreSQLIntegration")]
    public Task ProjectListSnapshotMatchesDetailAndReauthorizesAfterLoss() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var app = await KanbanHostedTestApp.CreateAsync(database);
                var graph = app.Graph;
                var actor = await app.LoginAsync(graph.Manager, graph.TenantA);
                var path = $"/api/projects?workspaceId={graph.Workspace.Id:D}&pageSize=1";
                var expected = new[] { graph.Project.Id, graph.CrossProjectNeighborTask.ProjectId };
                foreach (var search in new[] { "", "&search=BoArD" })
                {
                    for (var number = 1; number <= 3; number++)
                    {
                        using var response = await actor.GetAsync(path + search + $"&page={number}");
                        var page = await ReadPagingJsonAsync(response);
                        Assert.Equal(2, page.GetProperty("totalCount").GetInt32());
                        Assert.Equal(expected.Skip(number - 1).Take(1), PagingIds(page));
                        Assert.DoesNotContain(graph.UnauthorizedProject.Name, page.GetRawText(), StringComparison.Ordinal);
                        Assert.DoesNotContain(graph.CrossTenantProject.Name, page.GetRawText(), StringComparison.Ordinal);
                        if (number == 3) continue;
                        var row = Assert.Single(page.GetProperty("items").EnumerateArray());
                        using var open = await actor.GetAsync($"/api/projects/{expected[number - 1]:D}");
                        var detail = await ReadPagingJsonAsync(open);
                        foreach (var field in new[] { "id", "title", "workspaceId", "status", "uiPermissions" })
                            Assert.Equal(detail.GetProperty(field).GetRawText(), row.GetProperty(field).GetRawText());
                    }
                }
                await app.SetWorkspaceMembershipStatusAsync(
                    graph.TenantA, graph.Workspace, graph.Manager, MembershipStatus.Suspended);
                using var next = await actor.GetAsync(path + "&page=2");
                var removed = await ReadPagingJsonAsync(next);
                Assert.Equal(0, removed.GetProperty("totalCount").GetInt32());
                Assert.Empty(PagingIds(removed));
                using var denied = await actor.GetAsync($"/api/projects/{graph.Project.Id:D}");
                Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                Assert.DoesNotContain(graph.Project.Name, await denied.Content.ReadAsStringAsync(), StringComparison.Ordinal);
            });

    private static async Task VerifySnapshotAsync(KanbanHostedTestApp app, ProjectListBarrier barrier)
    {
        var graph = app.Graph;
        var actor = await app.LoginAsync(graph.Manager, graph.TenantA);
        var path = $"/api/projects?workspaceId={graph.Workspace.Id:D}&pageSize=1";
        foreach (var search in new[] { "", "&search=CANONICAL" })
        {
            var expectedCount = search.Length == 0 ? 2 : 1;
            using var beyond = await actor.GetAsync(path + search + "&page=3");
            var empty = await ReadPagingJsonAsync(beyond);
            Assert.Equal(expectedCount, empty.GetProperty("totalCount").GetInt32());
            Assert.Empty(PagingIds(empty));

            // Commit after count (or after the single ordinal-search input query),
            // before the remaining row and permission queries.
            barrier.AfterProjectRead = () => app.SetWorkspaceMembershipStatusAsync(
                graph.TenantA, graph.Workspace, graph.Manager, MembershipStatus.Suspended);
            using var response = await actor.GetAsync(path + search);
            var page = await ReadPagingJsonAsync(response);
            Assert.Null(barrier.AfterProjectRead);
            Assert.Equal(expectedCount, page.GetProperty("totalCount").GetInt32());
            var row = Assert.Single(page.GetProperty("items").EnumerateArray());
            Assert.Equal(graph.Project.Id, row.GetProperty("id").GetGuid());
            Assert.Equal(graph.Project.Name, row.GetProperty("title").GetString());
            Assert.True(row.GetProperty("uiPermissions").GetProperty("canCreateTask").GetBoolean());

            using var subsequent = await actor.GetAsync(path + search);
            var denied = await ReadPagingJsonAsync(subsequent);
            Assert.Empty(PagingIds(denied));
            Assert.Equal(0, denied.GetProperty("totalCount").GetInt32());
            Assert.DoesNotContain(graph.Project.Name, denied.GetRawText(), StringComparison.Ordinal);
            await app.SetWorkspaceMembershipStatusAsync(
                graph.TenantA, graph.Workspace, graph.Manager, MembershipStatus.Active);
        }

        barrier.BeforeSnapshot = () => app.SetTenantMembershipStatusAsync(
            graph.TenantA, graph.Manager, TenantUserStatus.Suspended);
        using var expired = await actor.GetAsync(path);
        Assert.Null(barrier.BeforeSnapshot);
        Assert.Equal(HttpStatusCode.Unauthorized, expired.StatusCode);
        Assert.DoesNotContain(graph.Project.Name, await expired.Content.ReadAsStringAsync(), StringComparison.Ordinal);
    }
}

public sealed partial class Wpc02CCanonicalProjectCreatePostgreSqlTests
{
    [PostgreSqlFact]
    [Trait("Category", "PostgreSQLIntegration")]
    public Task ProjectListSnapshotComparesSplitAndSingleStatementWithRepositoryPages() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
        {
            var graph = await SeedAuthorityAsync(database, "list");
            var actor = graph.DelegatedUserId;
            await using var writer = CreateTenantContext(database, graph);
            await ComparePagesAsync(database, graph, actor, writer);
        });

    private static async Task ComparePagesAsync(string database, AuthorityGraph graph, Guid actor, AppDbContext writer)
    {
        var project = new Project
        {
            TenantId = graph.TenantId, WorkspaceId = graph.WorkspaceId,
            OwnerUserId = graph.OwnerUserId, CreatedByUserId = graph.OwnerUserId,
            Name = "Archived", Slug = "archived", VersionNo = 1,
            Status = ProjectStatus.Archived, Visibility = ProjectVisibility.MembersOnly,
            ActivationState = ProjectActivationState.NeverActivated
        };
        writer.Projects.Add(project);
        await writer.SaveChangesAsync();
        var barrier = new ProjectListBarrier();
        var tenant = new CurrentTenantService();
        tenant.SetTenant(graph.TenantId, graph.TenantSlug);
        await using var reader = new AppDbContext(new DbContextOptionsBuilder<AppDbContext>()
            .UseNpgsql(database).AddInterceptors(barrier).Options, tenant);
        var source = reader.ListableProjectsFor(actor).Where(p =>
            p.WorkspaceId == graph.WorkspaceId && p.Status == ProjectStatus.Archived);
        var ordered = source.OrderBy(p => p.Name).ThenBy(p => p.Id);
        var repo = new ProjectRepository(reader);
        var query = new ProjectListQuery(WorkspaceId: graph.WorkspaceId, Archived: true, PageSize: 1);

        async Task AddReaderAsync()
        {
            writer.ProjectMembers.Add(new ProjectMember
            {
                TenantId = graph.TenantId, ProjectId = project.Id, UserId = actor,
                Role = ProjectRole.Viewer, JoinedAt = graph.Now
            });
            await writer.SaveChangesAsync();
            writer.ChangeTracker.Clear();
        }
        async Task RemoveReaderAsync() =>
            Assert.Equal(1, await writer.ProjectMembers.Where(m =>
                m.ProjectId == project.Id && m.UserId == actor).ExecuteDeleteAsync());

        // Characterize the old two-statement shape with no shared snapshot.
        await AddReaderAsync();
        barrier.AfterProjectRead = RemoveReaderAsync;
        Assert.Equal(1, await source.CountAsync());
        Assert.Null(barrier.AfterProjectRead);
        Assert.Empty(await ordered.Take(1).ToListAsync());

        // A nullable sentinel preserves the total when the requested page has no rows.
        async Task CheckSingleStatementAsync(int offset, int total, Guid? expected)
        {
            var before = barrier.ProjectReads;
            var result = await ordered.Skip(offset).Take(1).Select(p => (Guid?)p.Id)
                .DefaultIfEmpty().Select(id => new { Id = id, Total = source.Count() }).ToListAsync();
            Assert.Equal(before + 1, barrier.ProjectReads);
            var row = Assert.Single(result);
            Assert.Equal(total, row.Total);
            Assert.Equal(expected, row.Id);
        }
        await AddReaderAsync();
        await CheckSingleStatementAsync(1, 1, null);
        barrier.AfterProjectRead = RemoveReaderAsync;
        await CheckSingleStatementAsync(0, 1, project.Id);
        Assert.Null(barrier.AfterProjectRead);
        await CheckSingleStatementAsync(0, 0, null);

        await AddReaderAsync();
        var beyond = await repo.ListVisiblePageAsync(actor, query with { Page = 2 });
        Assert.Equal(1, beyond!.TotalCount);
        Assert.Empty(beyond.Items);
        barrier.AfterProjectRead = RemoveReaderAsync;
        var page = await repo.ListVisiblePageAsync(actor, query);
        Assert.Null(barrier.AfterProjectRead);
        Assert.Equal(1, page!.TotalCount);
        Assert.Equal(project.Id, Assert.Single(page.Items).Id);
        var next = await repo.ListVisiblePageAsync(actor, query);
        Assert.Equal(0, next!.TotalCount);
        Assert.Empty(next.Items);
        Assert.Null(reader.Database.CurrentTransaction);

        await using var weak = await reader.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted);
        await Assert.ThrowsAsync<InvalidOperationException>(() => repo.ListVisiblePageAsync(actor, query));
        Assert.Same(weak, reader.Database.CurrentTransaction);
    }
}
