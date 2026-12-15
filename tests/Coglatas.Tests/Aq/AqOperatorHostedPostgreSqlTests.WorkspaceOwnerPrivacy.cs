using System.Net;
using System.Text.Json;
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
    public Task OwnerPrivacyDeniesCurrentWorkspaceAdminWithManagedCapabilities() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var host = await AdmissionHost.CreateAsync(database);
                await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                var membership = await db.WorkspaceMembers.SingleAsync(row =>
                    row.WorkspaceId == host.Workspace.Id && row.UserId == host.Actor.Id);
                membership.Role = WorkspaceRole.Admin;
                foreach (var capability in new[] { "survey.questions.edit", "survey.manage", "feedback.read.managed", "feedback.export.aggregate" })
                    db.Add(new CapabilityGrant
                    {
                        TenantId = host.Tenant.Id, SubjectUserId = host.Actor.Id, GrantedByUserId = host.Actor.Id,
                        CapabilityKey = capability, ScopeType = CapabilityScopeType.Workspace,
                        ScopeId = host.Workspace.Id, GrantedAt = DateTimeOffset.UtcNow
                    });
                var form = FormDefinition.Create(host.Tenant.Id, host.Recipient.Id, host.Workspace.Id, null, null,
                    FormPurpose.Survey, "Synthetic privacy control");
                var now = DateTimeOffset.UtcNow;
                var version = FormVersion.Publish(form, 1,
                    [new SurveyField("answer", "Question", SurveyFieldType.Text, true, [])], now);
                var publication = WorkspaceSurveyPublication.Publish(host.Workspace, form, version);
                var submission = FormSubmission.SubmitWorkspaceSurvey(publication, version,
                    new Dictionary<string, JsonElement> { ["answer"] = JsonSerializer.SerializeToElement("Synthetic response") }, now);
                db.AddRange(form, version, publication, submission);
                await db.SaveChangesAsync();
                await host.LoginAsync();

                var catalogue = $"/api/v1/core/workspaces/{host.Workspace.Id:D}/survey-forms";
                var ownRoute = $"/api/v1/core/forms/{form.Id:D}";
                var detail = catalogue + $"/{form.Id:D}";
                var summary = ownRoute + $"/workspace-publication/summary?versionId={version.Id:D}";
                Assert.Contains((await GetAsync(host.Client, catalogue)).GetProperty("items").EnumerateArray(),
                    row => row.GetProperty("id").GetGuid() == form.Id);
                Assert.Equal(form.Id, (await GetAsync(host.Client, detail)).GetProperty("id").GetGuid());
                Assert.Equal(1L, (await GetAsync(host.Client, summary)).GetProperty("responses").GetInt64());
                using (var denied = await SendAsync(host.Client, HttpMethod.Put, ownRoute + "/workspace-sharing",
                    new AqChangeWorkspaceSurveySharingRequest(true, 1)))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);

                // Simulate the persisted choice of the other creator, not an administrator mutation.
                form.ChangeWorkspaceSurveySharing(host.Recipient.Id, 1, true);
                await db.SaveChangesAsync();

                Assert.DoesNotContain((await GetAsync(host.Client, catalogue)).GetProperty("items").EnumerateArray(),
                    row => row.GetProperty("id").GetGuid() == form.Id);
                foreach (var path in new[] { detail, ownRoute + "/question-draft", ownRoute + "/versions", summary,
                    ownRoute + "/workspace-publication/response-catalogue", ownRoute + "/workspace-sharing" })
                {
                    using var denied = await host.Client.GetAsync(path);
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                }

                form.ChangeWorkspaceSurveySharing(host.Recipient.Id, 2, false);
                await db.SaveChangesAsync();
                Assert.Equal(1L, (await GetAsync(host.Client, summary)).GetProperty("responses").GetInt64());
            });
}
