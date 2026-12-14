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
    public Task WorkspaceAppearanceReloadsThroughTheDraftAndFollowsPinnedQuestionVersions() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var host = await AdmissionHost.CreateAsync(database, environmentName: "Test",
                    configurationOverrides: new Dictionary<string, string?>
                    {
                        ["AQ:EnableQuestionDraftArchival"] = "true",
                        ["AQ:EnablePublicSurveys"] = "true"
                    });
                await host.LoginAsync();

                await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                var member = await db.WorkspaceMembers.SingleAsync(row =>
                    row.WorkspaceId == host.Workspace.Id && row.UserId == host.Actor.Id);
                member.Role = WorkspaceRole.Admin;
                foreach (var capability in new[] { "survey.questions.edit", "survey.manage" })
                {
                    db.Set<CapabilityGrant>().Add(new CapabilityGrant
                    {
                        TenantId = host.Tenant.Id,
                        SubjectUserId = host.Actor.Id,
                        GrantedByUserId = host.Actor.Id,
                        CapabilityKey = capability,
                        ScopeType = CapabilityScopeType.Workspace,
                        ScopeId = host.Workspace.Id,
                        GrantedAt = DateTimeOffset.UtcNow.AddMinutes(-1)
                    });
                }
                await db.SaveChangesAsync();

                var form = await WriteAsync(host.Client, HttpMethod.Post, "/api/v1/core/forms",
                    new AqCreateFormRequest(new("workspace", host.Workspace.Id), "survey", "Workspace appearance", null),
                    HttpStatusCode.Created);
                var formRoute = $"/api/v1/core/forms/{form.GetProperty("id").GetGuid():D}";
                var draftRoute = formRoute + "/question-draft";
                var versionsRoute = formRoute + "/versions";
                var publicationRoute = formRoute + "/workspace-publication";
                var question = new AqFormField("feedback", "Feedback", "text", true, null, null);
                var theme = new AqCustomDraftTheme("#FFFFFF", "#29374C", "#143C75", "#F0F4FA",
                    "light", "systemSerif", "large", "spacious");
                var save = new AqReplaceQuestionDraftRequest(0, [question], Appearance: new AqDraftAppearanceChange("custom", theme));

                using var guest = AqPostgreSqlScenario.CreateGuestClient(host);
                guest.DefaultRequestHeaders.Add("X-Tenant-Slug", host.Tenant.Slug);
                using (var unauthorized = await SendAsync(guest, HttpMethod.Put, draftRoute, save))
                    Assert.Equal(HttpStatusCode.Unauthorized, unauthorized.StatusCode);

                var draft = await WriteAsync(host.Client, HttpMethod.Put, draftRoute, save);
                var revision = draft.GetProperty("revision").GetInt64();
                using (var stale = await SendAsync(host.Client, HttpMethod.Put, draftRoute, save))
                    Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);
                using (var contrastFailure = await SendAsync(host.Client, HttpMethod.Put, draftRoute, save with
                {
                    ExpectedVersionNo = revision,
                    Appearance = new AqDraftAppearanceChange("custom", theme with { ActionText = theme.ActionBackground })
                }))
                    Assert.Equal(HttpStatusCode.BadRequest, contrastFailure.StatusCode);

                var reloaded = await GetAsync(host.Client, draftRoute);
                var inheritedAction = reloaded.GetProperty("inheritedTheme").GetProperty("actionBackground").GetString();
                Assert.Equal(theme.ActionBackground, reloaded.GetProperty("customTheme").GetProperty("actionBackground").GetString());
                var publishRequest = new AqPublishQuestionVersionRequest(1, "publish", null, null, null, ExpectedDraftRevision: revision);
                var first = await WriteAsync(host.Client, HttpMethod.Post, versionsRoute, publishRequest, HttpStatusCode.Created);
                var firstId = first.GetProperty("id").GetGuid();
                var publication = await WriteAsync(host.Client, HttpMethod.Put, publicationRoute,
                    new AqWorkspaceSurveyPublishRequest(firstId, 0));
                var entry = await WriteAsync(host.Client, HttpMethod.Post, publicationRoute + "/public-code/rotate",
                    new AqChangeCodeRequest(publication.GetProperty("versionNo").GetInt64(), null));
                var publicRoute = $"/api/v1/public/surveys/{entry.GetProperty("entryRef").GetString()}";
                var initialPublicTheme = (await GetAsync(guest, publicRoute)).GetProperty("theme");
                Assert.Equal(theme.ActionBackground, initialPublicTheme.GetProperty("actionBackground").GetString());
                Assert.Equal(theme.Font, initialPublicTheme.GetProperty("font").GetString());

                var active = await GetAsync(host.Client, draftRoute);
                await WriteAsync(host.Client, HttpMethod.Put, draftRoute,
                    new AqReplaceQuestionDraftRequest(active.GetProperty("revision").GetInt64(), null, Archive: true));
                var restored = await WriteAsync(host.Client, HttpMethod.Put, draftRoute,
                    new AqReplaceQuestionDraftRequest(0, null, RestoreFromVersionId: firstId));
                Assert.Equal(theme.ActionBackground, restored.GetProperty("customTheme").GetProperty("actionBackground").GetString());

                var reset = await WriteAsync(host.Client, HttpMethod.Put, draftRoute,
                    new AqReplaceQuestionDraftRequest(restored.GetProperty("revision").GetInt64(), [question],
                        Appearance: new AqDraftAppearanceChange(null)));
                Assert.False(reset.TryGetProperty("customTheme", out _));
                var second = await WriteAsync(host.Client, HttpMethod.Post, versionsRoute, publishRequest with
                {
                    ExpectedVersionNo = 2,
                    ExpectedDraftRevision = reset.GetProperty("revision").GetInt64()
                }, HttpStatusCode.Created);
                var beforeActivation = (await GetAsync(guest, publicRoute)).GetProperty("theme");
                Assert.Equal(theme.ActionBackground, beforeActivation.GetProperty("actionBackground").GetString());

                await WriteAsync(host.Client, HttpMethod.Put, publicationRoute,
                    new AqWorkspaceSurveyPublishRequest(second.GetProperty("id").GetGuid(), entry.GetProperty("versionNo").GetInt64()));
                var nextPublicTheme = (await GetAsync(guest, publicRoute)).GetProperty("theme");
                Assert.Equal(inheritedAction, nextPublicTheme.GetProperty("actionBackground").GetString());
                var pinned = await db.FormVersions.SingleAsync(item => item.Id == firstId);
                Assert.Equal(theme.ActionBackground, pinned.ReadWorkspaceAppearance()?.Theme.ActionBackground.ToString());
            });
}
