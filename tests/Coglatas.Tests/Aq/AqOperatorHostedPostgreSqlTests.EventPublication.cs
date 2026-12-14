using System.Net;
using Coglatas.Domain.Enums;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Tests.Aq;

public sealed partial class AqOperatorHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task ExplicitEventPublicationRequiresCurrentGrantAndDraftStatus() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            await using (var fixture = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database))
            {
                var draft = await fixture.ActivityEvents.SingleAsync(row => row.Id == activity.Id);
                draft.Status = EventStatus.Draft;
                await fixture.SaveChangesAsync();
            }

            await host.LoginAsync();
            var route = $"/api/v1/core/events/{activity.Id:D}/publish";
            using (var denied = await SendAsync(host.Client, HttpMethod.Post, route, new { }))
                Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);

            await GrantOperatorAsync(database, host, project);
            var published = await WriteAsync(host.Client, HttpMethod.Post, route, new { });
            Assert.Equal(activity.Id, published.GetProperty("id").GetGuid());
            Assert.Equal(project.Id, published.GetProperty("projectId").GetGuid());
            Assert.Equal("published", published.GetProperty("status").GetString());

            using (var stale = await SendAsync(host.Client, HttpMethod.Post, route, new { }))
                Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);

            await using var verification = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            Assert.Equal(EventStatus.Published, (await verification.ActivityEvents.SingleAsync(row => row.Id == activity.Id)).Status);
        });
}
