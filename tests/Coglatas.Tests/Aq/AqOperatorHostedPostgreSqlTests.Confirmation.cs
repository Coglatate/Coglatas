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
    [PostgreSqlFact]
    public Task WorkspaceConfirmationIsPinnedToTheAcceptedReceiptAcrossRepublication() =>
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
                        GrantedAt = DateTimeOffset.UtcNow.AddMinutes(-1)
                    });
                await db.SaveChangesAsync();

                const string title = "Confirmation survey";
                const string firstMessage = "Thanks for answering.\nKeep this receipt for your records.";
                const string replacementMessage = "Thanks for answering the revised survey.";
                var form = await WriteAsync(host.Client, HttpMethod.Post, "/api/v1/core/forms",
                    new AqCreateFormRequest(new("workspace", host.Workspace.Id), "survey", title, null),
                    HttpStatusCode.Created);
                var formId = form.GetProperty("id").GetGuid();
                var formPath = $"/api/v1/core/forms/{formId:D}";
                var metadata = formPath + "/metadata";
                var request = new AqUpdateWorkspaceSurveyMetadataRequest(title, null, title, null,
                    Confirmation: new(null, firstMessage));
                using var guest = AqPostgreSqlScenario.CreateGuestClient(host);
                guest.DefaultRequestHeaders.Add("X-Tenant-Slug", host.Tenant.Slug);
                using (var denied = await SendAsync(guest, HttpMethod.Patch, metadata, request))
                    Assert.Equal(HttpStatusCode.Unauthorized, denied.StatusCode);
                using (var tooLong = await SendAsync(host.Client, HttpMethod.Patch, metadata,
                    request with { Confirmation = new(null, new string('a', 1001)) }))
                    Assert.Equal(HttpStatusCode.BadRequest, tooLong.StatusCode);
                await WriteAsync(host.Client, HttpMethod.Patch, metadata, request);
                var settingsPath = $"/api/v1/core/workspaces/{host.Workspace.Id:D}/survey-forms/{formId:D}";
                Assert.Equal(firstMessage, (await GetAsync(host.Client, settingsPath)).GetProperty("confirmationMessage").GetString());

                AqFormField[] fields = [new("question", "Response", "text", true, null, null)];
                var draft = await WriteAsync(host.Client, HttpMethod.Put, formPath + "/question-draft",
                    new AqReplaceQuestionDraftRequest(0, fields));
                var first = await WriteAsync(host.Client, HttpMethod.Post, formPath + "/versions",
                    new AqPublishQuestionVersionRequest(1, "publish", null, null, null,
                        ExpectedDraftRevision: draft.GetProperty("revision").GetInt64()), HttpStatusCode.Created);
                var firstId = first.GetProperty("id").GetGuid();
                var publicationPath = formPath + "/workspace-publication";
                var initial = await WriteAsync(host.Client, HttpMethod.Put, publicationPath, new AqWorkspaceSurveyPublishRequest(firstId, 0));
                var code = await WriteAsync(host.Client, HttpMethod.Post, publicationPath + "/public-code/rotate",
                    new AqChangeCodeRequest(initial.GetProperty("versionNo").GetInt64(), null));
                var publicPath = "/api/v1/public/surveys/" + code.GetProperty("entryRef").GetString();
                var submissionPath = publicPath + "/submissions";

                var replace = request with { ExpectedVersionNo = 2, Confirmation = new(firstMessage, replacementMessage) };
                using (var stale = await SendAsync(host.Client, HttpMethod.Patch, metadata, replace with
                    { Confirmation = new(null, replacementMessage) }))
                    Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);
                await WriteAsync(host.Client, HttpMethod.Patch, metadata, replace);
                var firstAnswer = await GetAnswerBodyAsync(guest);
                const string idempotencyKey = "workspace-confirmation-first";
                using var accepted = await SendAsync(guest, HttpMethod.Post, submissionPath, firstAnswer, idempotencyKey);
                Assert.Equal(HttpStatusCode.Created, accepted.StatusCode);
                Assert.Equal(firstMessage, await ReadMessageAsync(accepted));

                var currentDraft = await GetAsync(host.Client, formPath + "/question-draft");
                var next = await WriteAsync(host.Client, HttpMethod.Post, formPath + "/versions",
                    new AqPublishQuestionVersionRequest(2, "publish", null, "Review the revised confirmation.", null,
                        ExpectedDraftRevision: currentDraft.GetProperty("revision").GetInt64()), HttpStatusCode.Created);
                var nextId = next.GetProperty("id").GetGuid();
                var currentPublication = await GetAsync(host.Client, publicationPath);
                await WriteAsync(host.Client, HttpMethod.Put, publicationPath,
                    new AqWorkspaceSurveyPublishRequest(nextId, currentPublication.GetProperty("versionNo").GetInt64()));
                using var replay = await SendAsync(guest, HttpMethod.Post, submissionPath, firstAnswer, idempotencyKey);
                Assert.Equal(HttpStatusCode.Created, replay.StatusCode);
                Assert.Equal(await accepted.Content.ReadAsStringAsync(), await replay.Content.ReadAsStringAsync());
                using var nextAccepted = await SendAsync(guest, HttpMethod.Post, submissionPath, await GetAnswerBodyAsync(guest), "workspace-confirmation-second");
                Assert.Equal(HttpStatusCode.Created, nextAccepted.StatusCode);
                Assert.Equal(replacementMessage, await ReadMessageAsync(nextAccepted));

                var history = await db.Set<FormVersion>().Where(row => row.FormDefinitionId == formId)
                    .OrderBy(row => row.Number).Select(row => row.WorkspaceConfirmationMessage).ToArrayAsync();
                Assert.Collection(history,
                    message => Assert.Equal(firstMessage, message),
                    message => Assert.Equal(replacementMessage, message));
                var downgrade = await Assert.ThrowsAsync<PostgresException>(() =>
                    PostgreSqlMigrationTestDatabase.MigrateAsync(database, "20261213131725_PinWorkspaceSurveyBranches"));
                Assert.Equal(PostgresErrorCodes.CheckViolation, downgrade.SqlState);
                Assert.Contains("Workspace Survey confirmation messages exist", downgrade.MessageText);

                async Task<object> GetAnswerBodyAsync(HttpClient client)
                {
                    var survey = await GetAsync(client, publicPath);
                    Assert.False(survey.TryGetProperty("confirmationMessage", out _));
                    return new
                    {
                        versionRef = survey.GetProperty("versionRef").GetString(),
                        schemaDigest = survey.GetProperty("schemaDigest").GetString(),
                        answers = new[] { new { fieldKey = "question", value = "Synthetic answer" } }
                    };
                }

                static async Task<string?> ReadMessageAsync(HttpResponseMessage response)
                {
                    using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
                    return body.RootElement.GetProperty("data").GetProperty("confirmationMessage").GetString();
                }
            });
}
