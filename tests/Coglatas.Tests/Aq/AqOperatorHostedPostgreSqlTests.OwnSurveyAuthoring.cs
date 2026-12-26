using System.Net;
using System.Text.Json;
using Coglatas.Application.Forms.SurveyManagement;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Application.Tenancy;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using AdmissionHost = Coglatas.Tests.PostgreSql.ConversationAdmissionHostedHttpTests.AdmissionHost;

namespace Coglatas.Tests.Aq;

public sealed partial class AqOperatorHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task DedicatedOwnSurveyGrantAllowsOnlyOwnBasicWorkspaceAuthoring() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var host = await AdmissionHost.CreateAsync(database, environmentName: "Test",
                    configurationOverrides: new Dictionary<string, string?> { ["AQ:EnablePublicSurveys"] = "true" });
                await host.LoginAsync();
                await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                var membership = await db.WorkspaceMembers.SingleAsync(row =>
                    row.WorkspaceId == host.Workspace.Id && row.UserId == host.Actor.Id);
                membership.Role = WorkspaceRole.Member;
                var other = FormDefinition.Create(host.Tenant.Id, host.Recipient.Id, host.Workspace.Id,
                    null, null, FormPurpose.Survey, "Other private survey");
                var otherVersion = FormVersion.Publish(other, 1,
                    [new SurveyField("own", "Question", SurveyFieldType.Text, true, [])], DateTimeOffset.UtcNow);
                var otherPublication = WorkspaceSurveyPublication.Publish(host.Workspace, other, otherVersion);
                db.AddRange(other, otherVersion, otherPublication);
                await db.SaveChangesAsync();

                var catalogue = $"/api/v1/core/workspaces/{host.Workspace.Id:D}/survey-forms";
                const string formsRoute = "/api/v1/core/forms";
                var request = new AqCreateFormRequest(new("workspace", host.Workspace.Id),
                    "survey", "Own survey", null);
                using (var denied = await SendAsync(host.Client, HttpMethod.Post, formsRoute, request))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                var grant = new CapabilityGrant
                {
                    TenantId = host.Tenant.Id, SubjectUserId = host.Actor.Id, GrantedByUserId = host.Actor.Id,
                    CapabilityKey = CapabilityKeys.SurveyOwnAuthor, ScopeType = CapabilityScopeType.Workspace,
                    ScopeId = host.Workspace.Id, GrantedAt = DateTimeOffset.UtcNow.AddMinutes(-1)
                };
                db.Add(grant);
                await db.SaveChangesAsync();

                var accessPath = $"/api/v1/core/forms/workspace-access?workspaceId={host.Workspace.Id:D}";
                var access = await GetAsync(host.Client, accessPath);
                Assert.True(access.GetProperty("canOpenCatalogue").GetBoolean());
                Assert.True(access.GetProperty("onlyOwnAuthoring").GetBoolean());
                var templates = await GetAsync(host.Client, accessPath + "&templateManagement=true");
                Assert.False(templates.GetProperty("canOpenCatalogue").GetBoolean());

                Assert.Empty((await GetAsync(host.Client, catalogue)).GetProperty("items").EnumerateArray());
                var created = await WriteAsync(host.Client, HttpMethod.Post, formsRoute, request, HttpStatusCode.Created);
                var id = created.GetProperty("id").GetGuid();
                var own = formsRoute + "/" + id.ToString("D");
                var foreign = formsRoute + "/" + other.Id.ToString("D");
                var sharing = await GetAsync(host.Client, own + "/workspace-sharing");
                Assert.Equal(id, sharing.GetProperty("formId").GetGuid());
                Assert.True(sharing.GetProperty("shareWithTeachers").GetBoolean());
                Assert.True(sharing.GetProperty("shareWithAdministrators").GetBoolean());
                var privateReceipt = await WriteAsync(host.Client, HttpMethod.Put, own + "/workspace-sharing",
                    new AqChangeWorkspaceSurveySharingRequest(false, false, sharing.GetProperty("revision").GetInt64()));
                Assert.False(privateReceipt.GetProperty("shareWithTeachers").GetBoolean());
                Assert.False(privateReceipt.GetProperty("shareWithAdministrators").GetBoolean());
                using (var staleSharing = await SendAsync(host.Client, HttpMethod.Put, own + "/workspace-sharing",
                    new AqChangeWorkspaceSurveySharingRequest(true, true, sharing.GetProperty("revision").GetInt64())))
                    Assert.Equal(HttpStatusCode.Conflict, staleSharing.StatusCode);
                using (var denied = await SendAsync(host.Client, HttpMethod.Put, foreign + "/workspace-sharing",
                    new AqChangeWorkspaceSurveySharingRequest(true, true, 1)))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                var listed = Assert.Single((await GetAsync(host.Client, catalogue)).GetProperty("items").EnumerateArray());
                Assert.Equal(id, listed.GetProperty("id").GetGuid());
                Assert.True(listed.GetProperty("createdByCurrentActor").GetBoolean());
                Assert.True(listed.GetProperty("canPublishFirstVersion").GetBoolean());
                Assert.False(listed.GetProperty("canReadHistory").GetBoolean());
                Assert.Equal(id, (await GetAsync(host.Client, catalogue + "/" + id.ToString("D"))).GetProperty("id").GetGuid());
                using (var denied = await host.Client.GetAsync(catalogue + "/" + other.Id.ToString("D")))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                using (var denied = await host.Client.GetAsync(foreign + "/question-draft"))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                var change = new AqUpdateWorkspaceSurveyMetadataRequest("Own survey", null, "Edited own survey", null);
                var updated = await WriteAsync(host.Client, HttpMethod.Patch, own + "/metadata", change);
                Assert.Equal("Edited own survey", updated.GetProperty("title").GetString());
                using (var denied = await SendAsync(host.Client, HttpMethod.Patch, foreign + "/metadata", change))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                var question = new AqFormField("own", "Question", "text", true, null, null);
                var draftRequest = new AqReplaceQuestionDraftRequest(0, [question]);
                var draft = await WriteAsync(host.Client, HttpMethod.Put, own + "/question-draft", draftRequest);
                Assert.True(draft.GetProperty("revision").GetInt64() > 0);
                using (var denied = await SendAsync(host.Client, HttpMethod.Put, foreign + "/question-draft", draftRequest))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                using (var denied = await SendAsync(host.Client, HttpMethod.Post, formsRoute,
                    request with { Owner = new("workspace", Guid.NewGuid()) }))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                using (var denied = await SendAsync(host.Client, HttpMethod.Post, formsRoute,
                    request with { Owner = new("project", Guid.NewGuid()) }))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                var theme = new AqCustomDraftTheme("#FFFFFF", "#29374C", "#143C75", "#F0F4FA",
                    "light", "systemSerif", "large", "spacious");
                var appearance = draftRequest with
                {
                    ExpectedVersionNo = draft.GetProperty("revision").GetInt64(),
                    Appearance = new AqDraftAppearanceChange("custom", theme)
                };
                using (var denied = await SendAsync(host.Client, HttpMethod.Put, foreign + "/question-draft", appearance))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                draft = await WriteAsync(host.Client, HttpMethod.Put, own + "/question-draft", appearance);
                Assert.Equal(theme.ActionBackground, draft.GetProperty("customTheme").GetProperty("actionBackground").GetString());
                var reloadedDesign = await GetAsync(host.Client, own + "/question-draft");
                Assert.Equal(theme.Font, reloadedDesign.GetProperty("customTheme").GetProperty("font").GetString());
                Assert.Equal(draft.GetProperty("revision").GetInt64(), reloadedDesign.GetProperty("revision").GetInt64());
                using (var staleDesign = await SendAsync(host.Client, HttpMethod.Put, own + "/question-draft", appearance))
                    Assert.Equal(HttpStatusCode.Conflict, staleDesign.StatusCode);
                var currentAppearance = appearance with { ExpectedVersionNo = draft.GetProperty("revision").GetInt64() };
                using (var denied = await SendAsync(host.Client, HttpMethod.Put, own + "/question-draft",
                    currentAppearance with { Appearance = null, Branch = new AqDraftBranchChange(null) }))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                var publicationPath = own + "/workspace-publication";
                var foreignPublicationPath = foreign + "/workspace-publication";
                var publish = new AqPublishQuestionVersionRequest(created.GetProperty("versionNo").GetInt64(),
                    "publish", null, null, null, ExpectedDraftRevision: draft.GetProperty("revision").GetInt64());
                using (var denied = await SendAsync(host.Client, HttpMethod.Post, foreign + "/versions", publish))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                using (var denied = await host.Client.GetAsync(foreignPublicationPath))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                var version = await WriteAsync(host.Client, HttpMethod.Post, own + "/versions", publish, HttpStatusCode.Created);
                var versionId = version.GetProperty("id").GetGuid();
                Assert.Single((await GetAsync(host.Client, own + "/versions")).GetProperty("items").EnumerateArray());
                Assert.Equal(versionId, (await GetAsync(host.Client, own + "/versions/" + versionId.ToString("D")))
                    .GetProperty("id").GetGuid());
                using (var denied = await host.Client.GetAsync(foreign + "/versions/" + versionId.ToString("D")))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                using (var denied = await SendAsync(host.Client, HttpMethod.Put, foreignPublicationPath,
                    new AqWorkspaceSurveyPublishRequest(versionId, 0)))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                using (var denied = await SendAsync(host.Client, HttpMethod.Put, publicationPath,
                    new AqWorkspaceSurveyPublishRequest(versionId, 0, "unsupported-header-review")))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                var publication = await WriteAsync(host.Client, HttpMethod.Put, publicationPath,
                    new AqWorkspaceSurveyPublishRequest(versionId, 0));
                Assert.Equal(versionId, publication.GetProperty("formVersionId").GetGuid());
                Assert.True(publication.GetProperty("receptionOpen").GetBoolean());
                var codePath = publicationPath + "/public-code/rotate";
                var codeRequest = new AqChangeCodeRequest(publication.GetProperty("versionNo").GetInt64(), null);
                using (var denied = await SendAsync(host.Client, HttpMethod.Post,
                    foreignPublicationPath + "/public-code/rotate", codeRequest))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                var configuration = host.Services.GetRequiredService<IConfiguration>();
                const string publicSwitch = "AQ:EnablePublicSurveys";
                configuration[publicSwitch] = "false";
                using (var disabled = await SendAsync(host.Client, HttpMethod.Post, codePath, codeRequest))
                    Assert.Equal(HttpStatusCode.NotFound, disabled.StatusCode);
                Assert.False((await GetAsync(host.Client, publicationPath)).GetProperty("hasActivePublicCode").GetBoolean());
                configuration[publicSwitch] = "true";
                var issued = await WriteAsync(host.Client, HttpMethod.Post, codePath, codeRequest);
                var share = await GetAsync(host.Client, publicationPath + "/qr-share");
                Assert.Equal($"/app/aq/surveys/{issued.GetProperty("entryRef").GetString()}",
                    new Uri(share.GetProperty("surveyUrl").GetString()!).AbsolutePath);
                Assert.StartsWith("iVBORw0KGgo", share.GetProperty("pngBase64").GetString());
                using (var denied = await host.Client.GetAsync(foreignPublicationPath + "/qr-share"))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                using (var denied = await host.Client.GetAsync(publicationPath + "/history"))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                using var guest = AqPostgreSqlScenario.CreateGuestClient(host);
                guest.DefaultRequestHeaders.Add("X-Tenant-Slug", host.Tenant.Slug);
                var publicPath = "/api/v1/public/surveys/" + issued.GetProperty("entryRef").GetString();
                configuration[publicSwitch] = "false";
                using (var disabled = await guest.GetAsync(publicPath))
                    Assert.Equal(HttpStatusCode.NotFound, disabled.StatusCode);
                using (var disabled = await host.Client.GetAsync(publicationPath + "/qr-share"))
                    Assert.Equal(HttpStatusCode.NotFound, disabled.StatusCode);
                using (var disabled = await SendAsync(host.Client, HttpMethod.Post, codePath,
                    new AqChangeCodeRequest(issued.GetProperty("versionNo").GetInt64(), null)))
                    Assert.Equal(HttpStatusCode.NotFound, disabled.StatusCode);
                configuration[publicSwitch] = "true";
                var restoredShare = await GetAsync(host.Client, publicationPath + "/qr-share");
                Assert.Equal(share.GetProperty("surveyUrl").GetString(), restoredShare.GetProperty("surveyUrl").GetString());
                var publicSurvey = await GetAsync(guest, publicPath);
                using (var submitted = await SendAsync(guest, HttpMethod.Post, publicPath + "/submissions", new
                {
                    versionRef = publicSurvey.GetProperty("versionRef").GetString(),
                    schemaDigest = publicSurvey.GetProperty("schemaDigest").GetString(),
                    answers = new[] { new { fieldKey = "own", value = "Synthetic response" } }
                }, "own-workspace-survey-first-response"))
                    Assert.Equal(HttpStatusCode.Created, submitted.StatusCode);

                var ownVersionQuery = $"?versionId={versionId:D}";
                var summaryPath = publicationPath + "/summary" + ownVersionQuery;
                var summary = await GetAsync(host.Client, summaryPath);
                Assert.Equal(1, summary.GetProperty("responses").GetInt64());
                Assert.False(summary.GetProperty("canExportAggregate").GetBoolean());
                var responses = (await GetAsync(host.Client, publicationPath + "/response-catalogue")).GetProperty("items");
                var responseId = Assert.Single(responses.EnumerateArray()).GetProperty("id").GetGuid();
                Assert.Equal(responseId, (await GetAsync(host.Client, publicationPath + $"/responses/{responseId:D}"))
                    .GetProperty("id").GetGuid());
                using (var denied = await host.Client.GetAsync(foreignPublicationPath + $"/summary?versionId={otherVersion.Id:D}"))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                using (var denied = await host.Client.GetAsync(foreignPublicationPath + "/response-catalogue"))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);

                var stopped = await WriteAsync(host.Client, HttpMethod.Patch, publicationPath + "/reception",
                    new AqWorkspaceSurveyReceptionRequest(false, issued.GetProperty("versionNo").GetInt64()));
                Assert.False(stopped.GetProperty("receptionOpen").GetBoolean());
                using (var stale = await SendAsync(host.Client, HttpMethod.Post, codePath, codeRequest))
                    Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);
                var published = Assert.Single((await GetAsync(host.Client, catalogue + "?state=published")).GetProperty("items").EnumerateArray());
                Assert.Equal(id, published.GetProperty("id").GetGuid());
                Assert.True(published.GetProperty("canEditPublishedMetadata").GetBoolean());
                Assert.True(published.GetProperty("canManageOwnPublication").GetBoolean());
                Assert.False(published.GetProperty("canReadHistory").GetBoolean());
                Assert.False(published.TryGetProperty("workspaceSubmittedResponseCount", out _));

                grant.RevokedAt = DateTimeOffset.UtcNow;
                await db.SaveChangesAsync();
                using (var denied = await SendAsync(host.Client, HttpMethod.Put, own + "/question-draft", currentAppearance))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                using (var denied = await host.Client.GetAsync(catalogue))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                using (var denied = await host.Client.GetAsync(own + "/question-draft"))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                using (var denied = await host.Client.GetAsync(publicationPath))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                using (var denied = await host.Client.GetAsync(summaryPath))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                using (var denied = await SendAsync(host.Client, HttpMethod.Post, codePath,
                    new AqChangeCodeRequest(stopped.GetProperty("versionNo").GetInt64(), null)))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                using (var denied = await SendAsync(host.Client, HttpMethod.Post, formsRoute, request))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                grant.RevokedAt = null;
                membership.Status = MembershipStatus.Suspended;
                await db.SaveChangesAsync();
                using (var denied = await SendAsync(host.Client, HttpMethod.Put, own + "/question-draft", currentAppearance))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                using (var denied = await host.Client.GetAsync(catalogue))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                using (var denied = await host.Client.GetAsync(publicationPath + "/qr-share"))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                using (var denied = await host.Client.GetAsync(own + "/question-draft"))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);

                var persisted = await db.Set<FormDefinition>().AsNoTracking().SingleAsync(row => row.Id == id);
                Assert.Equal(host.Actor.Id, persisted.CreatedByUserId);
                Assert.Equal(host.Workspace.Id, persisted.WorkspaceId);
                Assert.Equal("Edited own survey", persisted.Title);
                Assert.True(persisted.WorkspaceTeachersExcluded);
                Assert.True(persisted.WorkspaceAdministratorsExcluded);
                Assert.Equal(2L, persisted.WorkspaceSharingRevision);
                Assert.Equal("Other private survey", (await db.Set<FormDefinition>().AsNoTracking()
                    .SingleAsync(row => row.Id == other.Id)).Title);
            });

    [PostgreSqlFact]
    public Task OwnWorkspaceSurveyExportRevalidatesTheOwnerGrantAtDownload() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var host = await AdmissionHost.CreateAsync(database, environmentName: "Test",
                    enableDurableFeedbackExports: true);
                await host.LoginAsync();
                await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                var member = await db.WorkspaceMembers.SingleAsync(row =>
                    row.WorkspaceId == host.Workspace.Id && row.UserId == host.Actor.Id);
                member.Role = WorkspaceRole.Member;
                var now = DateTimeOffset.UtcNow;
                var grant = new CapabilityGrant
                {
                    TenantId = host.Tenant.Id, SubjectUserId = host.Actor.Id, GrantedByUserId = host.Actor.Id,
                    CapabilityKey = CapabilityKeys.SurveyOwnAuthor, ScopeType = CapabilityScopeType.Workspace,
                    ScopeId = host.Workspace.Id, GrantedAt = now
                };
                db.Add(grant);

                (string Path, string Query) SeedPublishedSurvey(Guid author, string title)
                {
                    var form = FormDefinition.Create(host.Tenant.Id, author, host.Workspace.Id, null, null,
                        FormPurpose.Survey, title);
                    var version = FormVersion.Publish(form, 1,
                        [new SurveyField("own", "Question", SurveyFieldType.Text, true, [])], now);
                    var publication = WorkspaceSurveyPublication.Publish(host.Workspace, form, version);
                    var answer = FormSubmission.SubmitWorkspaceSurvey(publication, version,
                        new Dictionary<string, JsonElement> { ["own"] = JsonSerializer.SerializeToElement("Synthetic answer") }, now);
                    db.AddRange(form, version, publication, answer);
                    return ($"/api/v1/core/forms/{form.Id:D}/workspace-publication", $"?versionId={version.Id:D}");
                }

                var (ownPath, ownQuery) = SeedPublishedSurvey(host.Actor.Id, "Own export source");
                var (foreignPath, foreignQuery) = SeedPublishedSurvey(host.Recipient.Id, "Other export source");
                await db.SaveChangesAsync();
                var summary = await GetAsync(host.Client, ownPath + "/summary" + ownQuery);
                Assert.True(summary.GetProperty("canExportAggregate").GetBoolean());
                var selection = new FeedbackCsvRequest("aggregate", ["questionLabel", "responseCount"]);
                using (var denied = await SendAsync(host.Client, HttpMethod.Post, foreignPath + "/exports" + foreignQuery,
                    selection, "foreign-owner-export"))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                var queued = await WriteAsync(host.Client, HttpMethod.Post, ownPath + "/exports" + ownQuery,
                    selection, HttpStatusCode.Accepted, "own-survey-aggregate-export");
                var requestPath = ownPath + $"/exports/{queued.GetProperty("exportRequestId").GetGuid():D}";
                var ready = await WriteAsync(host.Client, HttpMethod.Post, requestPath + "/retry", new { });
                Assert.Equal("ready", ready.GetProperty("state").GetString());
                var downloadGrant = await WriteAsync(host.Client, HttpMethod.Post, requestPath + "/download-grants",
                    new { }, HttpStatusCode.Created, "own-survey-export-grant");
                var downloadPath = requestPath + $"/download-grants/{downloadGrant.GetProperty("grantId").GetGuid():D}/content";
                using (var downloaded = await host.Client.GetAsync(downloadPath))
                    Assert.Equal(HttpStatusCode.OK, downloaded.StatusCode);

                var revokedGrant = await WriteAsync(host.Client, HttpMethod.Post, requestPath + "/download-grants",
                    new { }, HttpStatusCode.Created, "own-survey-export-revoked-grant");
                var revokedDownloadPath = requestPath + $"/download-grants/{revokedGrant.GetProperty("grantId").GetGuid():D}/content";
                grant.RevokedAt = DateTimeOffset.UtcNow;
                await db.SaveChangesAsync();
                using (var denied = await host.Client.GetAsync(revokedDownloadPath))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
            });
}
