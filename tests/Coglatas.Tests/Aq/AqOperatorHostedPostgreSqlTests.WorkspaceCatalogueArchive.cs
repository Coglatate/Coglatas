using System.Net;
using Coglatas.Application.Forms.SurveyManagement;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;
using AdmissionHost = Coglatas.Tests.PostgreSql.ConversationAdmissionHostedHttpTests.AdmissionHost;

namespace Coglatas.Tests.Aq;

public sealed partial class AqOperatorHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task WorkspaceCatalogueDiscoversArchivedFormsSeparatelyFromActiveFormsAndDeletedForms() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var host = await AdmissionHost.CreateAsync(database);
                await using var foreign = await AdmissionHost.CreateAsync(database);
                await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                var membership = await db.WorkspaceMembers.SingleAsync(row =>
                    row.WorkspaceId == host.Workspace.Id && row.UserId == host.Actor.Id);
                membership.Role = WorkspaceRole.Admin;
                var editGrant = Grant("survey.questions.edit");
                var manageGrant = Grant("survey.manage");
                db.AddRange(editGrant, manageGrant);
                await db.SaveChangesAsync();
                await host.LoginAsync();
                await foreign.LoginAsync();

                const string forms = "/api/v1/core/forms";
                var active = await CreateFormAsync(host.Client, host.Workspace.Id, "Active survey");
                var archivedPublished = await CreateFormAsync(host.Client, host.Workspace.Id, "Archived A");
                var archivedDraft = await CreateFormAsync(host.Client, host.Workspace.Id, "Archived B");
                var deleted = await CreateFormAsync(host.Client, host.Workspace.Id, "Archived C");
                var version = await WriteAsync(host.Client, HttpMethod.Post, $"{forms}/{archivedPublished:D}/versions",
                    new AqPublishQuestionVersionRequest(1, "publish", [new("feedback", "Historical question", "text", true, null, null)],
                        null, null), HttpStatusCode.Created);
                var publicationId = version.GetProperty("id").GetGuid();
                var route = $"/api/v1/core/workspaces/{host.Workspace.Id:D}/survey-forms";
                var lifecycle = $"{route}/{archivedPublished:D}/lifecycle";
                var reviewed = await GetAsync(host.Client, $"{route}/{archivedPublished:D}");
                var activeRevision = reviewed.GetProperty("lifecycleRevision").GetString()!;
                using (var denied = await SendAsync(foreign.Client, HttpMethod.Patch, lifecycle,
                    new AqChangeWorkspaceFormLifecycleRequest("archived", activeRevision)))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                Assert.True((await WriteAsync(host.Client, HttpMethod.Patch, lifecycle,
                    new AqChangeWorkspaceFormLifecycleRequest("archived", activeRevision))).GetBoolean());

                foreach (var id in new[] { archivedDraft, deleted })
                {
                    // Include historic archived and deleted rows created before the lifecycle command.
                    await db.Database.ExecuteSqlInterpolatedAsync(
                        $"""UPDATE form_definitions SET "Status" = 'Archived' WHERE "Id" = {id}""");
                }
                var deletedForm = await db.Set<FormDefinition>().SingleAsync(form => form.Id == deleted);
                deletedForm.MarkDeleted(DateTimeOffset.UtcNow);
                await db.SaveChangesAsync();

                var activeRows = await GetAsync(host.Client, route);
                Assert.Equal(active, Assert.Single(activeRows.GetProperty("items").EnumerateArray()).GetProperty("id").GetGuid());

                var archives = route + "?state=archived&sort=title-asc";
                var firstPage = await GetAsync(host.Client, archives + "&pageSize=1");
                var first = Assert.Single(firstPage.GetProperty("items").EnumerateArray());
                Assert.Equal(archivedPublished, first.GetProperty("id").GetGuid());
                Assert.Equal("archived", first.GetProperty("state").GetString());
                Assert.True(first.GetProperty("canReadHistory").GetBoolean());
                Assert.False(first.TryGetProperty("canPublishFirstVersion", out _));
                Assert.False(first.TryGetProperty("workspacePublicationState", out _));
                var cursor = Uri.EscapeDataString(firstPage.GetProperty("nextCursor").GetString()!);
                var next = await GetAsync(host.Client, archives + "&cursor=" + cursor);
                Assert.Equal(archivedDraft, Assert.Single(next.GetProperty("items").EnumerateArray()).GetProperty("id").GetGuid());
                foreach (var invalid in new[] { route + "?sort=title-asc&cursor=" + cursor, archives + "&reception=open" })
                {
                    using var response = await host.Client.GetAsync(invalid);
                    Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
                }

                var history = $"{forms}/{archivedPublished:D}/history/publications/{publicationId:D}";
                var historical = await GetAsync(host.Client, history);
                Assert.Equal("Historical question", Assert.Single(historical.GetProperty("fields").EnumerateArray())
                    .GetProperty("label").GetString());
                foreach (var (client, deniedPath) in new[]
                {
                    (host.Client, $"{route}/{archivedPublished:D}"),
                    (host.Client, $"{forms}/{archivedPublished:D}/question-draft"),
                    (foreign.Client, archives),
                    (foreign.Client, history),
                })
                {
                    using var response = await client.GetAsync(deniedPath);
                    Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
                }

                var archivedRevision = first.GetProperty("lifecycleRevision").GetString()!;
                using (var stale = await SendAsync(host.Client, HttpMethod.Patch, lifecycle,
                    new AqChangeWorkspaceFormLifecycleRequest("active", activeRevision)))
                    Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);
                Assert.True((await WriteAsync(host.Client, HttpMethod.Patch, lifecycle,
                    new AqChangeWorkspaceFormLifecycleRequest("active", archivedRevision))).GetBoolean());
                var restored = await GetAsync(host.Client, $"{route}/{archivedPublished:D}");
                Assert.Equal(reviewed.GetProperty("versionNo").GetInt64(), restored.GetProperty("versionNo").GetInt64());
                Assert.Equal("published", restored.GetProperty("state").GetString());
                using (var replay = await SendAsync(host.Client, HttpMethod.Patch, lifecycle,
                    new AqChangeWorkspaceFormLifecycleRequest("archived", activeRevision)))
                    Assert.Equal(HttpStatusCode.Conflict, replay.StatusCode);
                var historyRows = await GetAsync(host.Client, $"{forms}/{archivedPublished:D}/history");
                var historyKinds = historyRows.GetProperty("items").EnumerateArray()
                    .Select(row => row.GetProperty("kind").GetString()).ToArray();
                Assert.Contains("form-archived", historyKinds);
                Assert.Contains("form-restored", historyKinds);
                Assert.True((await WriteAsync(host.Client, HttpMethod.Patch, lifecycle,
                    new AqChangeWorkspaceFormLifecycleRequest("archived",
                        restored.GetProperty("lifecycleRevision").GetString()!))).GetBoolean());

                manageGrant.RevokedAt = DateTimeOffset.UtcNow;
                await db.SaveChangesAsync();
                var visible = await GetAsync(host.Client, archives);
                Assert.All(visible.GetProperty("items").EnumerateArray(),
                    item => Assert.False(item.GetProperty("canReadHistory").GetBoolean()));
                using (var deniedHistory = await host.Client.GetAsync(history))
                    Assert.Equal(HttpStatusCode.NotFound, deniedHistory.StatusCode);

                var workspace = await db.Workspaces.SingleAsync(row => row.Id == host.Workspace.Id);
                workspace.Status = WorkspaceStatus.Archived;
                await db.SaveChangesAsync();
                using (var deniedCatalogue = await host.Client.GetAsync(archives))
                    Assert.Equal(HttpStatusCode.NotFound, deniedCatalogue.StatusCode);

                CapabilityGrant Grant(string key) => new()
                {
                    TenantId = host.Tenant.Id,
                    SubjectUserId = host.Actor.Id,
                    GrantedByUserId = host.Actor.Id,
                    CapabilityKey = key,
                    ScopeType = CapabilityScopeType.Workspace,
                    ScopeId = host.Workspace.Id,
                    GrantedAt = DateTimeOffset.UtcNow.AddMinutes(-1),
                };

                static async Task<Guid> CreateFormAsync(HttpClient client, Guid workspaceId, string title)
                {
                    var created = await WriteAsync(client, HttpMethod.Post, forms,
                        new AqCreateFormRequest(new("workspace", workspaceId), "survey", title, null),
                        HttpStatusCode.Created);
                    return created.GetProperty("id").GetGuid();
                }
            });
}
