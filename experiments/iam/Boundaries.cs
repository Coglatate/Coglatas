using System.Net;
using System.Text.Json;
using Coglatas.Domain.Enums;
using Coglatas.Application.Common.Tenancy;
using Coglatas.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Tests.PostgreSql;

public sealed partial class TaskV1Pr05KanbanHostedHttpTests
{
    [PostgreSqlFact]
    public async Task IamHostedProjectContract()
    {
        var reference = new Dictionary<(HttpStatusCode, string), string>();
        foreach (var mode in new[] { "direct", "framework", "bridge", "typed" })
        {
            await RunAsync(mode, false);
            await RunAsync(mode, true);
        }

        async Task CompareAsync(HttpResponseMessage response, string variant = "")
        {
            using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
            var envelope = json.RootElement;
            Assert.Equal((int)response.StatusCode, envelope.GetProperty("status").GetInt32());
            Assert.False(string.IsNullOrEmpty(envelope.GetProperty("requestId").GetString()));
            Assert.False(string.IsNullOrEmpty(envelope.GetProperty("traceId").GetString()));
            var error = envelope.GetProperty("error").GetRawText();
            if (!reference.TryAdd((response.StatusCode, variant), error))
                Assert.Equal(reference[(response.StatusCode, variant)], error);
        }

        Task RunAsync(string mode, bool offline) =>
            PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
                PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var app = await KanbanHostedTestApp.CreateAsync(database, services =>
                {
                    Wpc02CCanonicalProjectCreatePostgreSqlTests.ConfigureProbe(services, mode, offline);
                });
                var g = app.Graph;
                var path = $"/api/workspaces/{g.Workspace.Id:D}/projects";
                using var anonymous = await app.SendAnonymousGetAsync(g.TenantA, path + "/create-options");
                Assert.Equal(HttpStatusCode.Unauthorized, anonymous.StatusCode);
                var actor = await app.LoginAsync(g.Manager, g.TenantA);
                if (offline)
                {
                    using var unavailable = await actor.SendJsonAsync(HttpMethod.Post, path, new { title = "Offline" });
                    Assert.Equal(HttpStatusCode.ServiceUnavailable, unavailable.StatusCode);
                    await CompareAsync(unavailable);
                    return;
                }
                using var options = await actor.GetAsync(path + "/create-options");
                Assert.Equal(HttpStatusCode.OK, options.StatusCode);
                using var invalid = await actor.SendJsonAsync(HttpMethod.Post, path, new { title = "" });
                Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
                await CompareAsync(invalid);
                using var denied = await actor.SendJsonAsync(HttpMethod.Post, path, new { title = "Denied" });
                Assert.Equal(HttpStatusCode.Forbidden, denied.StatusCode);
                await CompareAsync(denied);
                using var missing = await actor.SendJsonAsync(HttpMethod.Post, path,
                    new { title = "Missing", groupId = Guid.NewGuid() });
                Assert.Equal(HttpStatusCode.NotFound, missing.StatusCode);
                await CompareAsync(missing, "group");

                var tenant = new CurrentTenantService();
                tenant.SetTenant(g.TenantA.Id, g.TenantA.Slug);
                await using var db = new AppDbContext(new DbContextOptionsBuilder<AppDbContext>()
                    .UseNpgsql(database).Options, tenant);
                var workspace = await db.Workspaces.SingleAsync(w => w.Id == g.Workspace.Id);
                workspace.Status = WorkspaceStatus.Archived;
                await db.SaveChangesAsync();
                using var archived = await actor.SendJsonAsync(HttpMethod.Post, path, new { title = "Archived" });
                Assert.Equal(HttpStatusCode.Conflict, archived.StatusCode);
                await CompareAsync(archived, "archive");
                workspace.Status = WorkspaceStatus.Active;
                var member = await db.WorkspaceMembers.SingleAsync(m =>
                    m.UserId == g.Manager.Id && m.WorkspaceId == workspace.Id);
                member.Role = WorkspaceRole.Owner;
                await db.SaveChangesAsync();

                var key = Guid.NewGuid().ToString("N");
                var before = await db.OutboxEvents.CountAsync(e => e.EventType == "Security.AuthorizationStateChanged.v1");
                var request = new { title = "Hosted IAM project" };
                using var created = await actor.SendJsonAsync(HttpMethod.Post, path, request, requestKey: key);
                Assert.Equal(HttpStatusCode.Created, created.StatusCode);
                using var replay = await actor.SendJsonAsync(HttpMethod.Post, path, request, requestKey: key);
                Assert.Equal(HttpStatusCode.Created, replay.StatusCode);
                Assert.NotNull(created.Headers.Location);
                Assert.Equal(created.Headers.Location, replay.Headers.Location);
                using var conflict = await actor.SendJsonAsync(HttpMethod.Post, path,
                    new { title = "Different" }, requestKey: key);
                Assert.Equal(HttpStatusCode.Conflict, conflict.StatusCode);
                await CompareAsync(conflict, "retry");
                var project = await db.Projects.SingleAsync(p => p.Name == request.title);
                Assert.Equal(1, await db.ProjectMembers.CountAsync(m => m.ProjectId == project.Id));
                Assert.Equal(1, await db.AuditLogs.CountAsync(a =>
                    a.EntityId == project.Id && a.Action == "ProjectCreated"));
                Assert.Equal(before + 1, await db.OutboxEvents.CountAsync(e =>
                    e.EventType == "Security.AuthorizationStateChanged.v1"));
                await app.SetWorkspaceMembershipStatusAsync(g.TenantA, g.Workspace, g.Manager, MembershipStatus.Suspended);
                using var hiddenPost = await actor.SendJsonAsync(HttpMethod.Post, path, new { title = "Hidden" });
                Assert.Equal(HttpStatusCode.NotFound, hiddenPost.StatusCode);
                await CompareAsync(hiddenPost);
                using var hidden = await actor.GetAsync(path + "/create-options");
                Assert.Equal(HttpStatusCode.NotFound, hidden.StatusCode);
                var body = await hidden.Content.ReadAsStringAsync();
                Assert.DoesNotContain(g.Workspace.Name, body, StringComparison.Ordinal);
                Assert.DoesNotContain("CapabilityDenied", body, StringComparison.Ordinal);
            });
    }
}

public sealed partial class Wpc02CCanonicalProjectCreatePostgreSqlTests
{
    [Fact]
    public Task IamBoundaryCollections() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
        {
            var graph = await SeedAuthorityAsync(database, "collections");
            await using var db = CreateTenantContext(database, graph);
            await db.Database.OpenConnectionAsync();
            await db.Database.ExecuteSqlRawAsync("""
                CREATE TEMP TABLE candidates AS
                SELECT i AS id, i%11<>0 AS local_scope, i%7<>0 AS active,
                       CASE WHEN i%3=0 THEN 'match' ELSE 'other' END AS title
                FROM generate_series(1,100000) i
                """);
            foreach (var n in new[] { 100, 1000, 10000, 100000 })
            foreach (var step in new[] { 2, 31 })
            {
                var ids = Enumerable.Range(1, n).Where(i => i % step == 0).ToArray();
                var expected = ids.Where(i => i % 11 != 0 && i % 7 != 0 && i % 3 == 0).ToArray();
                var local = db.Database.SqlQuery<int>($"""
                    SELECT id AS "Value" FROM candidates
                    WHERE local_scope AND active AND title='match' AND id <= {n}
                    """);
                foreach (var query in new[] { local.Where(i => i % step == 0), local.Where(i => ids.Contains(i)) })
                {
                    Assert.Equal(expected.Length, await query.CountAsync());
                    Assert.Equal(expected, await query.Order().ToArrayAsync());
                    Assert.Equal(expected.Skip(5).Take(5), await query.Order().Skip(5).Take(5).ToArrayAsync());
                    var cursor = expected.ElementAtOrDefault(4);
                    Assert.Equal(expected.Where(i => i > cursor).Take(5),
                        await query.Where(i => i > cursor).Order().Take(5).ToArrayAsync());
                    if (expected.Length > 5)
                    {
                        var revoked = expected[5];
                        Assert.Equal(expected.Skip(6).Take(5), await query
                            .Where(i => i > cursor && i != revoked).Order().Take(5).ToArrayAsync());
                    }
                }
            }
        });
}
