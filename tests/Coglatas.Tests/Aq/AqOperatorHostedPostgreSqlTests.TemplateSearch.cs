using System.Net;
using Coglatas.Application.Forms.SurveyManagement;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Tests.Aq;

public sealed partial class AqOperatorHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task TemplateSearchFindsAuthorizedTitlesAcrossLibrariesBeforePagination() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, _) =>
        {
            const string templates = "/api/v1/core/survey-templates";
            await host.LoginAsync();
            await GrantOperatorAsync(database, host, project);
            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var member = await db.Set<TenantUser>().SingleAsync(row => row.TenantId == host.Tenant.Id && row.UserId == host.Actor.Id);
            member.Role = TenantUserRole.Admin;
            var workspaceMember = await db.WorkspaceMembers.SingleAsync(row => row.WorkspaceId == project.WorkspaceId && row.UserId == host.Actor.Id);
            workspaceMember.Role = WorkspaceRole.Admin;
            await db.SaveChangesAsync();

            var form = await WriteAsync(host.Client, HttpMethod.Post, "/api/v1/core/forms",
                new AqCreateFormRequest(new("project", project.Id), "survey", "Template search source", null), HttpStatusCode.Created);
            var formId = form.GetProperty("id").GetGuid();
            var version = await WriteAsync(host.Client, HttpMethod.Post, $"/api/v1/core/forms/{formId:D}/versions",
                new AqPublishQuestionVersionRequest(1, "publish", [new("feedback", "Feedback", "text", true, null, null)], null, null),
                HttpStatusCode.Created);
            var versionId = version.GetProperty("id").GetGuid();
            var source = new AqFormCopySource(formId, versionId);
            var expectedIds = new HashSet<Guid>();
            foreach (var owner in new[] { new AqFormOwnerRequest("personal", host.Actor.Id),
                         new AqFormOwnerRequest("workspace", project.WorkspaceId), new AqFormOwnerRequest("tenant", host.Tenant.Id) })
            {
                var template = await WriteAsync(host.Client, HttpMethod.Post, templates,
                    new AqTemplatePublishRequest(0, source, $"Workshop {owner.ScopeType}", owner), HttpStatusCode.Created);
                expectedIds.Add(template.GetProperty("id").GetGuid());
            }

            var sourceVersion = await db.Set<FormVersion>().SingleAsync(row => row.Id == versionId);
            AddPersonalTemplate(host.Recipient.Id, "Workshop belonging to a colleague");
            AddPersonalTemplate(host.Actor.Id, "An unrelated title");
            AddPersonalTemplate(host.Actor.Id, "Retired workshop", retire: true);
            await db.SaveChangesAsync();

            var allPath = $"{templates}?scopeType=all&scopeId={project.WorkspaceId:D}";
            var query = allPath + "&search=%20WORKSHOP%20&pageSize=1";
            var page = await GetAsync(host.Client, query);
            var firstCursor = page.GetProperty("nextCursor").GetString()!;
            using (var wrongSearch = await host.Client.GetAsync(allPath + "&search=unrelated&cursor=" + Uri.EscapeDataString(firstCursor)))
                Assert.Equal(HttpStatusCode.BadRequest, wrongSearch.StatusCode);
            using (var tooLong = await host.Client.GetAsync(allPath + "&search=" + new string('a', 101)))
                Assert.Equal(HttpStatusCode.BadRequest, tooLong.StatusCode);
            using (var foreignScope = await host.Client.GetAsync($"{templates}?scopeType=all&scopeId={Guid.NewGuid():D}&search=workshop"))
                Assert.Equal(HttpStatusCode.NotFound, foreignScope.StatusCode);

            var ascending = await GetAsync(host.Client, query + "&sort=title-asc");
            Assert.Equal("Workshop personal", Assert.Single(ascending.GetProperty("items").EnumerateArray())
                .GetProperty("title").GetString());
            var orderedCursor = Uri.EscapeDataString(ascending.GetProperty("nextCursor").GetString()!);
            var ascendingSecond = await GetAsync(host.Client, query + "&sort=title-asc&cursor=" + orderedCursor);
            Assert.Equal("Workshop tenant", Assert.Single(ascendingSecond.GetProperty("items").EnumerateArray())
                .GetProperty("title").GetString());
            using (var wrongSort = await host.Client.GetAsync(query + "&sort=title-desc&cursor=" + orderedCursor))
                Assert.Equal(HttpStatusCode.BadRequest, wrongSort.StatusCode);
            var descending = await GetAsync(host.Client, query + "&sort=title-desc");
            Assert.Equal("Workshop workspace", Assert.Single(descending.GetProperty("items").EnumerateArray())
                .GetProperty("title").GetString());

            var actualIds = new HashSet<Guid>();
            var scopes = new HashSet<string>();
            while (true)
            {
                var row = Assert.Single(page.GetProperty("items").EnumerateArray());
                Assert.True(actualIds.Add(row.GetProperty("id").GetGuid()));
                scopes.Add(row.GetProperty("scope").GetString()!);
                if (!page.TryGetProperty("nextCursor", out var next) || next.GetString() is not { } cursor)
                    break;
                page = await GetAsync(host.Client, query + "&cursor=" + Uri.EscapeDataString(cursor));
            }
            Assert.True(expectedIds.SetEquals(actualIds));
            Assert.Equal(["personal", "tenant", "workspace"], scopes.Order());

            var personal = await GetAsync(host.Client, $"{templates}?scopeType=personal&scopeId={host.Actor.Id:D}&search=workshop");
            Assert.Equal("personal", Assert.Single(personal.GetProperty("items").EnumerateArray()).GetProperty("scope").GetString());

            var grant = await db.Set<CapabilityGrant>().SingleAsync(row => row.SubjectUserId == host.Actor.Id &&
                row.ScopeId == project.WorkspaceId && row.CapabilityKey == "survey.questions.edit");
            grant.RevokedAt = DateTimeOffset.UtcNow;
            await db.SaveChangesAsync();
            using var revoked = await host.Client.GetAsync(query);
            Assert.Equal(HttpStatusCode.NotFound, revoked.StatusCode);

            void AddPersonalTemplate(Guid owner, string title, bool retire = false)
            {
                var now = DateTimeOffset.UtcNow;
                var template = SurveyTemplate.Create(host.Tenant.Id, SurveyTemplateScope.Personal, owner);
                var published = template.Publish(0, sourceVersion, title, now);
                if (retire)
                    template.Retire(template.Revision, now);
                db.AddRange(template, published);
            }
        });
}
