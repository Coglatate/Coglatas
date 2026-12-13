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
    public Task WorkspacePublicationHistoryPagesAuthorizedChangesWithoutEntryCodes() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var host = await AdmissionHost.CreateAsync(database);
                var form = FormDefinition.Create(host.Tenant.Id, host.Actor.Id, host.Workspace.Id, null, null,
                    FormPurpose.Survey, "Synthetic Workshop Survey");
                var otherForm = FormDefinition.Create(host.Tenant.Id, host.Actor.Id, host.Workspace.Id, null, null,
                    FormPurpose.Survey, "Other Workspace Survey");
                var version = FormVersion.Publish(form, 1, [new("feedback", "Feedback", SurveyFieldType.Text, true, [])],
                    DateTimeOffset.UtcNow);
                await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                db.AddRange(form, otherForm, version);
                var membership = await db.WorkspaceMembers.SingleAsync(row =>
                    row.WorkspaceId == host.Workspace.Id && row.UserId == host.Actor.Id);
                membership.Role = WorkspaceRole.Admin;
                void Grant(string capability) => db.Set<CapabilityGrant>().Add(new CapabilityGrant
                {
                    TenantId = host.Tenant.Id,
                    SubjectUserId = host.Actor.Id,
                    GrantedByUserId = host.Actor.Id,
                    CapabilityKey = capability,
                    ScopeType = CapabilityScopeType.Workspace,
                    ScopeId = host.Workspace.Id,
                    GrantedAt = DateTimeOffset.UtcNow.AddMinutes(-1),
                });
                Grant("survey.questions.edit");
                await db.SaveChangesAsync();

                var publicationRoute = $"/api/v1/core/forms/{form.Id:D}/workspace-publication";
                var historyRoute = publicationRoute + "/history";
                using (var anonymous = await host.Client.GetAsync(historyRoute))
                    Assert.Equal(HttpStatusCode.Unauthorized, anonymous.StatusCode);
                await host.LoginAsync();
                using (var denied = await host.Client.GetAsync(historyRoute))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);

                Grant("survey.manage");
                await db.SaveChangesAsync();

                var published = await WriteAsync(host.Client, HttpMethod.Put, publicationRoute,
                    new AqWorkspaceSurveyPublishRequest(version.Id, 0));
                Assert.False(published.GetProperty("hasActivePublicCode").GetBoolean());
                var issued = await WriteAsync(host.Client, HttpMethod.Post, publicationRoute + "/public-code/rotate",
                    new AqChangeCodeRequest(published.GetProperty("versionNo").GetInt64(), null));
                var closed = await WriteAsync(host.Client, HttpMethod.Patch, publicationRoute + "/reception",
                    new AqWorkspaceSurveyReceptionRequest(false, issued.GetProperty("versionNo").GetInt64()));
                Assert.True(closed.GetProperty("hasActivePublicCode").GetBoolean());

                var firstPage = await GetAsync(host.Client, historyRoute + "?pageSize=1");
                var latest = Assert.Single(firstPage.GetProperty("items").EnumerateArray());
                Assert.Equal("reception-closed", latest.GetProperty("kind").GetString());
                var cursor = Uri.EscapeDataString(firstPage.GetProperty("nextCursor").GetString()!);
                var older = await GetAsync(host.Client, historyRoute + "?cursor=" + cursor);
                var changes = older.GetProperty("items").EnumerateArray().ToArray();
                Assert.Equal(["link-issued", "version-activated"], changes.Select(item => item.GetProperty("kind").GetString()));
                Assert.Equal(version.Id, changes[1].GetProperty("questionVersionId").GetGuid());
                Assert.Equal(1, changes[1].GetProperty("questionVersionNo").GetInt64());
                Assert.DoesNotContain(issued.GetProperty("entryRef").GetString()!, older.GetRawText());
                using var mismatched = await host.Client.GetAsync(
                    $"/api/v1/core/forms/{otherForm.Id:D}/workspace-publication/history?cursor={cursor}");
                Assert.Equal(HttpStatusCode.BadRequest, mismatched.StatusCode);
            });
}
