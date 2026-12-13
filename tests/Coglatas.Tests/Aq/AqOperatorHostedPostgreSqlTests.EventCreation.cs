using System.Net;
using System.Text.Json;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Tests.Aq;

public sealed partial class AqOperatorHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task ProjectEventCreationAccessRequiresCurrentScopeAndManageGrant() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            string Access(Guid workspaceId, Guid projectId) =>
                $"/api/v1/core/projects/aq-event-creation-access?projectId={projectId:D}&workspaceId={workspaceId:D}";

            var route = Access(project.WorkspaceId, project.Id);
            using (var anonymous = await host.Client.GetAsync(route))
                Assert.Equal(HttpStatusCode.Unauthorized, anonymous.StatusCode);

            await host.LoginAsync();
            using (var invalidProject = await host.Client.GetAsync(
                $"/api/v1/core/projects/aq-event-creation-access?projectId=invalid&workspaceId={project.WorkspaceId:D}"))
                Assert.Equal(HttpStatusCode.BadRequest, invalidProject.StatusCode);

            Assert.False((await GetAsync(host.Client, route)).GetProperty("canCreateEvent").GetBoolean());
            await GrantOperatorAsync(database, host, project);
            var allowed = await GetAsync(host.Client, route);
            Assert.Equal("canCreateEvent", Assert.Single(allowed.EnumerateObject()).Name);
            Assert.True(allowed.GetProperty("canCreateEvent").GetBoolean());
            Assert.False((await GetAsync(host.Client, Access(Guid.NewGuid(), project.Id)))
                .GetProperty("canCreateEvent").GetBoolean());
            Assert.False((await GetAsync(host.Client, Access(project.WorkspaceId, Guid.NewGuid())))
                .GetProperty("canCreateEvent").GetBoolean());

            using (var created = await SendAsync(host.Client, HttpMethod.Post, "/api/events", new
            {
                projectId = project.Id,
                title = "Synthetic first draft event",
                startsAt = activity.StartsAt,
                endsAt = activity.EndsAt,
                status = EventStatus.Draft
            }))
            {
                Assert.Equal(HttpStatusCode.OK, created.StatusCode);
                using var body = JsonDocument.Parse(await created.Content.ReadAsStringAsync());
                var id = body.RootElement.GetProperty("id").GetGuid();
                Assert.Equal(project.Id, body.RootElement.GetProperty("projectId").GetGuid());
                var eventRoute = $"/api/v1/core/events/{id:D}";
                Assert.Empty((await GetAsync(host.Client, eventRoute + "/presentations")).GetProperty("items").EnumerateArray());
                Assert.Empty((await GetAsync(host.Client, eventRoute + "/survey-campaigns")).GetProperty("items").EnumerateArray());

                var settingsRoute = eventRoute + "/feedback-settings";
                using (var unconfigured = await host.Client.GetAsync(settingsRoute))
                    Assert.Equal(HttpStatusCode.NotFound, unconfigured.StatusCode);
                await WriteAsync(host.Client, HttpMethod.Patch, settingsRoute, new
                {
                    expectedVersionNo = 1L,
                    startAt = activity.StartsAt,
                    endAt = activity.EndsAt,
                    timeZone = "UTC",
                    nameMode = "anonymous"
                });
                Assert.Equal(2, (await GetAsync(host.Client, settingsRoute)).GetProperty("versionNo").GetInt64());
                await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                var draft = await db.ActivityEvents.AsNoTracking().SingleAsync(row => row.Id == id);
                Assert.Equal(EventStatus.Draft, draft.Status);
                Assert.Equal(project.Id, draft.ProjectId);
                Assert.Null(draft.WorkspaceId);
                Assert.Null(draft.GroupId);
                var grant = await db.Set<CapabilityGrant>().SingleAsync(row => row.SubjectUserId == host.Actor.Id &&
                    row.ScopeId == project.WorkspaceId && row.CapabilityKey == "survey.manage");
                grant.RevokedAt = DateTimeOffset.UtcNow;
                await db.SaveChangesAsync();
            }

            Assert.False((await GetAsync(host.Client, route)).GetProperty("canCreateEvent").GetBoolean());
        });
}
