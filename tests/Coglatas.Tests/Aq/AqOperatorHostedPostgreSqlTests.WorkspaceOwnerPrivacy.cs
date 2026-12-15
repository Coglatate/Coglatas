using System.Net;
using System.Text.Json;
using Coglatas.Application.Forms.SurveyManagement;
using Coglatas.Application.Tenancy;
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
        AssertWorkspaceRoleSharingAsync(WorkspaceRole.Admin, SystemRole.User, teacher: false);

    [PostgreSqlFact]
    public Task OwnerPrivacyDistinguishesDesignatedTeacherFromAdministrator() =>
        AssertWorkspaceRoleSharingAsync(WorkspaceRole.Adviser, SystemRole.Teacher, teacher: true);

    [PostgreSqlFact]
    public Task OwnerPrivacyTreatsTeacherWithWorkspaceAdminRoleAsAdministrator() =>
        AssertWorkspaceRoleSharingAsync(WorkspaceRole.Admin, SystemRole.Teacher, teacher: false);

    [PostgreSqlFact]
    public Task OwnerPrivacyAppliesToLinkedEventManagement() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            const string core = "/api/v1/core";
            var eventRoute = $"{core}/events/{activity.Id:D}";
            await GrantOperatorAsync(database, host, project);
            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var member = await db.WorkspaceMembers.SingleAsync(row =>
                row.WorkspaceId == host.Workspace.Id && row.UserId == host.Actor.Id);
            member.Role = WorkspaceRole.Admin;
            var form = FormDefinition.Create(host.Tenant.Id, host.Recipient.Id, host.Workspace.Id,
                null, null, FormPurpose.Survey, "Synthetic Event-linked Workspace form");
            db.Add(form);
            await db.SaveChangesAsync();
            await host.LoginAsync();

            await WriteAsync(host.Client, HttpMethod.Patch, eventRoute + "/feedback-settings", new
            {
                expectedVersionNo = 1L, startAt = activity.StartsAt, endAt = activity.EndsAt, timeZone = "UTC"
            });
            var catalogue = eventRoute + "/survey-campaigns";
            var campaign = await WriteAsync(host.Client, HttpMethod.Post, catalogue,
                new AqCreateCampaignRequest(form.Id, null), HttpStatusCode.Created);
            var campaignId = campaign.GetProperty("id").GetGuid();
            var detail = $"{core}/survey-campaigns/{campaignId:D}";
            Assert.Equal(campaignId, (await GetAsync(host.Client, detail)).GetProperty("id").GetGuid());
            Assert.Contains((await GetAsync(host.Client, catalogue)).GetProperty("items").EnumerateArray(),
                row => row.GetProperty("id").GetGuid() == campaignId);

            form.ChangeWorkspaceSurveySharing(new(host.Recipient.Id, 1, true, false));
            await db.SaveChangesAsync();

            using (var denied = await host.Client.GetAsync(detail))
                Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
            Assert.DoesNotContain((await GetAsync(host.Client, catalogue)).GetProperty("items").EnumerateArray(),
                row => row.GetProperty("id").GetGuid() == campaignId);

            form.ChangeWorkspaceSurveySharing(new(host.Recipient.Id, 2, false, true));
            await db.SaveChangesAsync();
            Assert.Equal(campaignId, (await GetAsync(host.Client, detail)).GetProperty("id").GetGuid());
        });

    [PostgreSqlFact]
    public Task OwnerPrivacyProjectsSharingAuthorityInFullCatalogue() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, _) =>
        {
            await GrantOperatorAsync(database, host, project);
            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var member = await db.WorkspaceMembers.SingleAsync(row =>
                row.WorkspaceId == host.Workspace.Id && row.UserId == host.Actor.Id);
            member.Role = WorkspaceRole.Admin;
            var owned = FormDefinition.Create(host.Tenant.Id, host.Actor.Id, host.Workspace.Id,
                null, null, FormPurpose.Survey, "Synthetic creator survey");
            var other = FormDefinition.Create(host.Tenant.Id, host.Recipient.Id, host.Workspace.Id,
                null, null, FormPurpose.Survey, "Synthetic other survey");
            db.AddRange(owned, other);
            await db.SaveChangesAsync();
            await host.LoginAsync();
            var catalogue = $"/api/v1/core/workspaces/{host.Workspace.Id:D}/survey-forms";

            await AssertSharingAuthorityAsync(owned.Id, false);
            db.Add(new CapabilityGrant
            {
                TenantId = host.Tenant.Id, SubjectUserId = host.Actor.Id, GrantedByUserId = host.Actor.Id,
                CapabilityKey = CapabilityKeys.SurveyOwnAuthor, ScopeType = CapabilityScopeType.Workspace,
                ScopeId = host.Workspace.Id, GrantedAt = DateTimeOffset.UtcNow
            });
            await db.SaveChangesAsync();

            await AssertSharingAuthorityAsync(owned.Id, true);
            await AssertSharingAuthorityAsync(other.Id, false);

            async Task AssertSharingAuthorityAsync(Guid formId, bool permitted)
            {
                static bool HasSharingAuthority(JsonElement summary) =>
                    summary.TryGetProperty("canChangeWorkspaceSharing", out var capability) && capability.GetBoolean();

                var rows = (await GetAsync(host.Client, catalogue)).GetProperty("items").EnumerateArray();
                var row = Assert.Single(rows, item => item.GetProperty("id").GetGuid() == formId);
                Assert.Equal(permitted, HasSharingAuthority(row));
                var detail = await GetAsync(host.Client, catalogue + $"/{formId:D}");
                Assert.Equal(permitted, HasSharingAuthority(detail));
                using var sharing = await host.Client.GetAsync($"/api/v1/core/forms/{formId:D}/workspace-sharing");
                Assert.Equal(permitted ? HttpStatusCode.OK : HttpStatusCode.NotFound, sharing.StatusCode);
            }
        });

    private static Task AssertWorkspaceRoleSharingAsync(WorkspaceRole workspaceRole, SystemRole systemRole, bool teacher) =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var host = await AdmissionHost.CreateAsync(database);
                await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                var membership = await db.WorkspaceMembers.SingleAsync(row =>
                    row.WorkspaceId == host.Workspace.Id && row.UserId == host.Actor.Id);
                membership.Role = workspaceRole;
                var account = await db.Users.SingleAsync(row => row.Id == host.Actor.Id);
                account.SystemRole = systemRole;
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
                    new AqChangeWorkspaceSurveySharingRequest(false, false, 1)))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);

                // Simulate the persisted choice of the other creator, not an administrator mutation.
                form.ChangeWorkspaceSurveySharing(new(host.Recipient.Id, 1, !teacher, teacher));
                await db.SaveChangesAsync();

                Assert.DoesNotContain((await GetAsync(host.Client, catalogue)).GetProperty("items").EnumerateArray(),
                    row => row.GetProperty("id").GetGuid() == form.Id);
                foreach (var path in new[] { detail, ownRoute + "/question-draft", ownRoute + "/versions", summary,
                    ownRoute + "/workspace-publication/response-catalogue", ownRoute + "/workspace-sharing" })
                {
                    using var denied = await host.Client.GetAsync(path);
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                }

                // The opposite audience selection admits this role, subject to its existing grants.
                form.ChangeWorkspaceSurveySharing(new(host.Recipient.Id, 2, teacher, !teacher));
                await db.SaveChangesAsync();
                Assert.Equal(1L, (await GetAsync(host.Client, summary)).GetProperty("responses").GetInt64());
                form.ChangeWorkspaceSurveySharing(new(host.Recipient.Id, 3, false, false));
                await db.SaveChangesAsync();
                using (var denied = await host.Client.GetAsync(summary))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                form.ChangeWorkspaceSurveySharing(new(host.Recipient.Id, 4, true, true));
                await db.SaveChangesAsync();
                Assert.Equal(1L, (await GetAsync(host.Client, summary)).GetProperty("responses").GetInt64());
            });
}
