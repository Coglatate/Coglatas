using System.Net;
using System.Text.Json;
using Coglatas.Application.Forms.SurveyManagement;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using AdmissionHost = Coglatas.Tests.PostgreSql.ConversationAdmissionHostedHttpTests.AdmissionHost;

namespace Coglatas.Tests.Aq;

public sealed partial class AqOperatorHostedPostgreSqlTests
{
    [Fact]
    public void WorkspaceSurveyContentPatchValidatesBothValuesBeforeChangingTheForm()
    {
        var form = FormDefinition.Create(Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), null, null,
            FormPurpose.Survey, "Workspace survey");
        var original = new WorkspaceSurveyContentSettings("en", InstructionsEn: "Original instructions");
        form.UpdateWorkspaceSurveyContent(new(1, new("Original confirmation"), new(original)));

        var invalid = Assert.Throws<ArgumentException>(() =>
            form.UpdateWorkspaceSurveyContent(new(1, new("Replacement confirmation"), new(new("fr")))));
        Assert.Equal(nameof(WorkspaceSurveyContentPatch.Localization), invalid.ParamName);
        Assert.Equal("Original confirmation", form.WorkspaceConfirmationMessage);
        Assert.Equal(original, form.ReadWorkspaceContentSettings());

        form.AdvancePublicationVersion(1);
        Assert.Throws<InvalidOperationException>(() => form.UpdateWorkspaceSurveyContent(new(1, new(null), new(null))));
        Assert.Equal("Original confirmation", form.WorkspaceConfirmationMessage);
        Assert.Equal(original, form.ReadWorkspaceContentSettings());

        form.UpdateWorkspaceSurveyContent(new(2, new(null), null));
        Assert.Null(form.WorkspaceConfirmationMessage);
        Assert.Equal(original, form.ReadWorkspaceContentSettings());
    }

    [PostgreSqlFact]
    public Task WorkspaceLocalizedInstructionsStayPinnedWhileTheLegacyBaseDescriptionRemainsLive() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var host = await AdmissionHost.CreateAsync(database, configurationOverrides:
                    new Dictionary<string, string?> { ["AQ:EnablePublicSurveys"] = "true" });
                await host.LoginAsync();
                await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                var membership = await db.WorkspaceMembers.SingleAsync(row =>
                    row.WorkspaceId == host.Workspace.Id && row.UserId == host.Actor.Id);
                membership.Role = WorkspaceRole.Admin;
                foreach (var capability in new[] { "survey.questions.edit", "survey.manage" })
                    db.Add(new CapabilityGrant
                    {
                        TenantId = host.Tenant.Id, SubjectUserId = host.Actor.Id, GrantedByUserId = host.Actor.Id,
                        CapabilityKey = capability, ScopeType = CapabilityScopeType.Workspace, ScopeId = host.Workspace.Id,
                        GrantedAt = DateTimeOffset.UtcNow.AddMinutes(-1),
                    });
                await db.SaveChangesAsync();

                const string title = "Localized instructions";
                const string firstBase = "Original base instructions";
                const string secondBase = "Updated live instructions";
                var original = new WorkspaceSurveyContentSettings("en", "最初の説明");
                var updated = new WorkspaceSurveyContentSettings("ja", "変更した説明", "Updated English instructions");
                var form = await WriteAsync(host.Client, HttpMethod.Post, "/api/v1/core/forms",
                    new AqCreateFormRequest(new("workspace", host.Workspace.Id), "survey", title, firstBase), HttpStatusCode.Created);
                var formId = form.GetProperty("id").GetGuid();
                var formPath = $"/api/v1/core/forms/{formId:D}";
                var metadata = formPath + "/metadata";
                using var guest = AqPostgreSqlScenario.CreateGuestClient(host);
                guest.DefaultRequestHeaders.Add("X-Tenant-Slug", host.Tenant.Slug);
                var initialSettings = new AqUpdateWorkspaceSurveyMetadataRequest(title, firstBase, title, firstBase, ContentSettings: new(null, original));
                using (var denied = await SendAsync(guest, HttpMethod.Patch, metadata, initialSettings))
                    Assert.Equal(HttpStatusCode.Unauthorized, denied.StatusCode);
                using (var invalid = await SendAsync(host.Client, HttpMethod.Patch, metadata,
                    initialSettings with { Confirmation = new(null, "Valid confirmation"), ContentSettings = new(null, new("fr")) }))
                {
                    Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
                    using var response = JsonDocument.Parse(await invalid.Content.ReadAsStringAsync());
                    Assert.Equal("Choose Japanese or English, with translations of at most 4000 characters.",
                        response.RootElement.GetProperty("error").GetProperty("message").GetString());
                }

                using (var invalidConfirmation = await SendAsync(host.Client, HttpMethod.Patch, metadata,
                    initialSettings with { Confirmation = new(null, new string('a', 1001)) }))
                {
                    Assert.Equal(HttpStatusCode.BadRequest, invalidConfirmation.StatusCode);
                    using var response = JsonDocument.Parse(await invalidConfirmation.Content.ReadAsStringAsync());
                    Assert.Equal("The confirmation message must be plain text of at most 1000 characters.",
                        response.RootElement.GetProperty("error").GetProperty("message").GetString());
                }
                using (var tooLong = await SendAsync(host.Client, HttpMethod.Patch, metadata,
                    initialSettings with { ContentSettings = new(null, new("en", InstructionsEn: new string('a', 4001))) }))
                    Assert.Equal(HttpStatusCode.BadRequest, tooLong.StatusCode);
                var metadataAudits = db.AuditLogs.Where(record =>
                    record.EntityId == formId && record.Action == "aq.form.metadata.update");
                Assert.False(await metadataAudits.AnyAsync());
                await WriteAsync(host.Client, HttpMethod.Patch, metadata, initialSettings);
                Assert.Equal(1, await metadataAudits.CountAsync());
                var detailsPath = $"/api/v1/core/workspaces/{host.Workspace.Id:D}/survey-forms/{formId:D}";
                var details = await GetAsync(host.Client, detailsPath);
                Assert.Equal("en", details.GetProperty("contentSettings").GetProperty("defaultLanguage").GetString());

                AqFormField[] fields = [new("question", "Response", "text", true, null,
                    new SurveyFieldConstraints(LabelTranslations: new SurveyLabelTranslations(Ja: "回答")))];
                var draft = await WriteAsync(host.Client, HttpMethod.Put, formPath + "/question-draft",
                    new AqReplaceQuestionDraftRequest(0, fields));
                var firstId = await PublishQuestionsAsync(host.Client, formPath, 1, draft.GetProperty("revision").GetInt64());
                var publicationPath = formPath + "/workspace-publication";
                var first = await WriteAsync(host.Client, HttpMethod.Put, publicationPath, new AqWorkspaceSurveyPublishRequest(firstId, 0));
                var code = await WriteAsync(host.Client, HttpMethod.Post, publicationPath + "/public-code/rotate",
                    new AqChangeCodeRequest(first.GetProperty("versionNo").GetInt64(), null));
                var publicPath = "/api/v1/public/surveys/" + code.GetProperty("entryRef").GetString();
                var firstResponse = await GetAsync(guest, publicPath);
                Assert.Equal(firstBase, firstResponse.GetProperty("descriptionMarkdown").GetString());

                var change = new AqUpdateWorkspaceSurveyMetadataRequest(title, firstBase, title, secondBase, 2,
                    ContentSettings: new(original, updated));
                using (var stale = await SendAsync(host.Client, HttpMethod.Patch, metadata, change with { ContentSettings = new(null, updated) }))
                    Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);
                await WriteAsync(host.Client, HttpMethod.Patch, metadata, change);
                var stillFirst = await GetAsync(guest, publicPath);
                Assert.Equal(secondBase, stillFirst.GetProperty("descriptionMarkdown").GetString());
                Assert.Equal(firstResponse.GetProperty("versionRef").GetString(), stillFirst.GetProperty("versionRef").GetString());
                Assert.Equal(firstResponse.GetProperty("schemaDigest").GetString(), stillFirst.GetProperty("schemaDigest").GetString());
                var pinned = stillFirst.GetProperty("contentLocalization");
                Assert.Equal("en", pinned.GetProperty("defaultLanguage").GetString());
                Assert.Equal(firstBase, pinned.GetProperty("defaultInstructions").GetString());
                Assert.Equal(original.InstructionsJa, pinned.GetProperty("instructionsJa").GetString());

                var currentDraft = await GetAsync(host.Client, formPath + "/question-draft");
                var nextId = await PublishQuestionsAsync(host.Client, formPath, 2, currentDraft.GetProperty("revision").GetInt64());
                await WriteAsync(host.Client, HttpMethod.Put, publicationPath,
                    new AqWorkspaceSurveyPublishRequest(nextId, code.GetProperty("versionNo").GetInt64()));
                var secondResponse = await GetAsync(guest, publicPath);
                var revised = secondResponse.GetProperty("contentLocalization");
                Assert.Equal("ja", revised.GetProperty("defaultLanguage").GetString());
                Assert.Equal(secondBase, revised.GetProperty("defaultInstructions").GetString());
                Assert.Equal(updated.InstructionsEn, revised.GetProperty("instructionsEn").GetString());
                Assert.Equal("question", Assert.Single(secondResponse.GetProperty("fields").EnumerateArray()).GetProperty("fieldKey").GetString());
                var history = await GetAsync(host.Client, formPath + $"/history/publications/{firstId:D}");
                Assert.Equal(pinned.GetRawText(), history.GetProperty("contentLocalization").GetRawText());

                await WriteAsync(host.Client, HttpMethod.Patch, metadata,
                    new AqUpdateWorkspaceSurveyMetadataRequest(title, secondBase, title, secondBase, 3, ContentSettings: new(updated, null)));
                var downgrade = await Assert.ThrowsAsync<PostgresException>(() =>
                    PostgreSqlMigrationTestDatabase.MigrateAsync(database, "20261213225510_AddWorkspaceSurveySubmissionReview"));
                Assert.Equal(PostgresErrorCodes.CheckViolation, downgrade.SqlState);
                Assert.Contains("Workspace Survey localized content exists", downgrade.MessageText, StringComparison.Ordinal);

                static async Task<Guid> PublishQuestionsAsync(HttpClient client, string path, long version, long draftRevision)
                {
                    var response = await WriteAsync(client, HttpMethod.Post, path + "/versions",
                        new AqPublishQuestionVersionRequest(version, "publish", null,
                            version == 1 ? null : "Review the newly translated instructions.", null, ExpectedDraftRevision: draftRevision),
                        HttpStatusCode.Created);
                    return response.GetProperty("id").GetGuid();
                }
            });
}
