using System.Net;
using System.Text.Json;
using Coglatas.Domain.Enums;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Tests.PostgreSql;

public sealed partial class TaskV1Pr05KanbanHostedHttpTests
{
    [PostgreSqlFact]
    public async Task IamHostedProjectContract()
    {
        var reference = new Dictionary<HttpStatusCode, string>();
        foreach (var mode in new[] { "direct", "framework", "bridge", "typed" })
        {
            await RunAsync(mode);
        }

        async Task CompareAsync(HttpResponseMessage response)
        {
            using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
            var envelope = json.RootElement;
            Assert.Equal((int)response.StatusCode, envelope.GetProperty("status").GetInt32());
            Assert.False(string.IsNullOrEmpty(envelope.GetProperty("requestId").GetString()));
            Assert.False(string.IsNullOrEmpty(envelope.GetProperty("traceId").GetString()));
            var error = envelope.GetProperty("error").GetRawText();
            if (!reference.TryAdd(response.StatusCode, error))
                Assert.Equal(reference[response.StatusCode], error);
        }

        Task RunAsync(string mode) =>
            PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
                PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var app = await KanbanHostedTestApp.CreateAsync(database, services =>
                {
                    if (mode != "direct")
                        Wpc02CCanonicalProjectCreatePostgreSqlTests.ConfigureProbe(services, mode);
                });
                var g = app.Graph;
                var path = $"/api/workspaces/{g.Workspace.Id:D}/projects";
                using var anonymous = await app.SendAnonymousGetAsync(g.TenantA, path + "/create-options");
                Assert.Equal(HttpStatusCode.Unauthorized, anonymous.StatusCode);
                var actor = await app.LoginAsync(g.Manager, g.TenantA);
                using var options = await actor.GetAsync(path + "/create-options");
                Assert.Equal(HttpStatusCode.OK, options.StatusCode);
                using var invalid = await actor.SendJsonAsync(HttpMethod.Post, path, new { title = "" });
                Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
                await CompareAsync(invalid);
                using var denied = await actor.SendJsonAsync(HttpMethod.Post, path, new { title = "Denied" });
                Assert.Equal(HttpStatusCode.Forbidden, denied.StatusCode);
                await CompareAsync(denied);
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
