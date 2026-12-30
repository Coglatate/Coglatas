using System.IO.Compression;
using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using Coglatas.Application.Auth;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Forms.PublicSurveys;
using Coglatas.Application.Forms.SurveyManagement;
using Coglatas.Application.SurveyFeedback;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Tests.PostgreSql;
using Coglatas.Web.Configuration;
using Coglatas.Web.Models;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using AdmissionHost = Coglatas.Tests.PostgreSql.ConversationAdmissionHostedHttpTests.AdmissionHost;

namespace Coglatas.Tests.Aq;

[Trait("Feature", "AQ")]
[Trait("Category", "PostgreSQLIntegration")]
public sealed partial class AqOperatorHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task EventCatalogueReturnsTheSelectedSurveyOutsideTheCurrentPage() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            await GrantOperatorAsync(database, host, project);
            await host.LoginAsync();
            const string forms = "/api/v1/core/forms";
            async Task<Guid> CreateSurvey(Guid projectId, string title)
            {
                var form = await WriteAsync(host.Client, HttpMethod.Post, forms,
                    new AqCreateFormRequest(new("project", projectId), "survey", title, null), HttpStatusCode.Created);
                return form.GetProperty("id").GetGuid();
            }

            var first = await CreateSurvey(project.Id, "First Event Survey");
            var second = await CreateSurvey(project.Id, "Second Event Survey");
            var route = $"{forms}?eventId={activity.Id:D}&pageSize=1";
            var page = await GetAsync(host.Client, route);
            var inPage = Assert.Single(page.GetProperty("items").EnumerateArray()).GetProperty("id").GetGuid();
            var offPage = inPage == first ? second : first;
            var cursor = page.GetProperty("nextCursor").GetString();
            Assert.NotNull(cursor);
            Assert.False(page.TryGetProperty("selectedForm", out _));
            var alreadyListed = await GetAsync(host.Client, $"{route}&selectedFormId={inPage:D}");
            Assert.False(alreadyListed.TryGetProperty("selectedForm", out _));

            var withSelection = await GetAsync(host.Client, $"{route}&selectedFormId={offPage:D}");
            Assert.Equal(inPage, Assert.Single(withSelection.GetProperty("items").EnumerateArray()).GetProperty("id").GetGuid());
            Assert.Equal(cursor, withSelection.GetProperty("nextCursor").GetString());
            var selected = withSelection.GetProperty("selectedForm");
            Assert.Equal(offPage, selected.GetProperty("id").GetGuid());
            var revision = Assert.IsType<string>(selected.GetProperty("lifecycleRevision").GetString());

            var nextPage = await GetAsync(host.Client, $"{route}&cursor={Uri.EscapeDataString(cursor)}&selectedFormId={offPage:D}");
            Assert.Equal(offPage, Assert.Single(nextPage.GetProperty("items").EnumerateArray()).GetProperty("id").GetGuid());
            Assert.False(nextPage.TryGetProperty("selectedForm", out _));

            var lifecycle = $"/api/v1/core/events/{activity.Id:D}/forms/{offPage:D}/lifecycle";
            await WriteAsync(host.Client, HttpMethod.Patch, lifecycle,
                new AqChangeProjectFormLifecycleRequest("archived", revision));
            var absent = await GetAsync(host.Client, $"{route}&selectedFormId={offPage:D}");
            Assert.False(absent.TryGetProperty("selectedForm", out _));

            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var unrelatedProject = db.Projects.Add(new Project
            {
                TenantId = host.Tenant.Id, WorkspaceId = project.WorkspaceId,
                OwnerUserId = host.Actor.Id, CreatedByUserId = host.Actor.Id,
                Name = "Separate Project", Slug = "separate-project", Status = ProjectStatus.Active,
            }).Entity;
            db.ProjectMembers.Add(new ProjectMember
            {
                TenantId = host.Tenant.Id, ProjectId = unrelatedProject.Id, UserId = host.Actor.Id,
                Role = ProjectRole.Owner, JoinedAt = DateTimeOffset.UtcNow,
            });
            await db.SaveChangesAsync();
            var separate = await CreateSurvey(unrelatedProject.Id, "Unrelated Survey");
            var unrelated = await GetAsync(host.Client, $"{route}&selectedFormId={separate:D}");
            Assert.False(unrelated.TryGetProperty("selectedForm", out _));
        });

    [PostgreSqlFact]
    public Task WorkspaceAuthoringEditsRevisionCheckedSurveyDraftsWithoutAnEvent() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var host = await AdmissionHost.CreateAsync(database, environmentName: "Test",
                    enableDurableFeedbackExports: true, configurationOverrides:
                    new Dictionary<string, string?>
                    {
                        ["AQ:EnableQuestionDraftArchival"] = "true",
                        ["AQ:EnablePublicSurveys"] = "true"
                    });
                static string AccessRoute(Guid workspaceId) => $"/api/v1/core/forms/workspace-access?workspaceId={workspaceId:D}";
                var accessRoute = AccessRoute(host.Workspace.Id);
                using (var anonymous = await host.Client.GetAsync(accessRoute))
                    Assert.Equal(HttpStatusCode.Unauthorized, anonymous.StatusCode);

                await host.LoginAsync();
                var workspaceRoute = $"/api/v1/core/workspaces/{host.Workspace.Id:D}/survey-forms";
                var hidden = await GetAsync(host.Client, accessRoute);
                Assert.Single(hidden.EnumerateObject());
                Assert.False(hidden.GetProperty("canOpenCatalogue").GetBoolean());
                var unknown = await GetAsync(host.Client, AccessRoute(Guid.NewGuid()));
                Assert.Single(unknown.EnumerateObject());
                Assert.False(unknown.GetProperty("canOpenCatalogue").GetBoolean());
                using (var denied = await host.Client.GetAsync(workspaceRoute))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);

                await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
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
                    GrantedAt = DateTimeOffset.UtcNow.AddMinutes(-1)
                });
                await db.SaveChangesAsync();
                var withoutEditGrant = await GetAsync(host.Client, accessRoute);
                Assert.False(withoutEditGrant.GetProperty("canOpenCatalogue").GetBoolean());
                Grant("survey.questions.edit");
                await db.SaveChangesAsync();
                var visible = await GetAsync(host.Client, accessRoute);
                Assert.Single(visible.EnumerateObject());
                Assert.True(visible.GetProperty("canOpenCatalogue").GetBoolean());

                var draft = await WriteAsync(host.Client, HttpMethod.Post, "/api/v1/core/forms",
                    new AqCreateFormRequest(new("workspace", host.Workspace.Id), "survey", "Workspace draft", null),
                    HttpStatusCode.Created);
                var reopened = await GetAsync(host.Client, workspaceRoute);
                var listed = Assert.Single(reopened.GetProperty("items").EnumerateArray());
                Assert.Equal(draft.GetProperty("id").GetGuid(), listed.GetProperty("id").GetGuid());
                Assert.Equal("Workspace draft", listed.GetProperty("title").GetString());
                Assert.False(listed.GetProperty("canPublishFirstVersion").GetBoolean());

                var formRoute = $"/api/v1/core/forms/{draft.GetProperty("id").GetGuid():D}";
                var metadataRoute = formRoute + "/metadata";
                var metadata = new AqUpdateWorkspaceSurveyMetadataRequest("Workspace draft", null,
                    "Workspace draft updated", "Updated description");
                var updatedMetadata = await WriteAsync(host.Client, HttpMethod.Patch, metadataRoute, metadata);
                Assert.Equal("Workspace draft updated", updatedMetadata.GetProperty("title").GetString());
                Assert.Equal("Updated description", updatedMetadata.GetProperty("description").GetString());
                Assert.Equal(1, updatedMetadata.GetProperty("versionNo").GetInt64());
                using (var staleMetadata = await SendAsync(host.Client, HttpMethod.Patch, metadataRoute, metadata))
                    Assert.Equal(HttpStatusCode.Conflict, staleMetadata.StatusCode);

                var questionsRoute = formRoute + "/question-draft";
                var versionsRoute = formRoute + "/versions";
                var workspacePublicationRoute = formRoute + "/workspace-publication";
                var firstQuestion = new AqFormField("question", "Original question", "text", false, null, null);
                var secondQuestion = new AqFormField("second", "Second question", "text", true, null, null);
                var original = await WriteAsync(host.Client, HttpMethod.Put, questionsRoute,
                    new AqReplaceQuestionDraftRequest(0, [firstQuestion, secondQuestion]));
                var originalRevision = original.GetProperty("revision").GetInt64();
                var reorder = new AqReplaceQuestionDraftRequest(originalRevision, [secondQuestion, firstQuestion]);
                using var guest = AqPostgreSqlScenario.CreateGuestClient(host);
                guest.DefaultRequestHeaders.Add("X-Tenant-Slug", host.Tenant.Slug);
                using (var denied = await SendAsync(guest, HttpMethod.Put, questionsRoute, reorder))
                    Assert.Equal(HttpStatusCode.Unauthorized, denied.StatusCode);

                var reordered = await WriteAsync(host.Client, HttpMethod.Put, questionsRoute, reorder);
                var reorderedRevision = reordered.GetProperty("revision").GetInt64();
                Assert.True(reorderedRevision > originalRevision);
                using (var stale = await SendAsync(host.Client, HttpMethod.Put, questionsRoute,
                    new AqReplaceQuestionDraftRequest(originalRevision, [firstQuestion, secondQuestion])))
                    Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);
                var reloaded = await GetAsync(host.Client, questionsRoute);
                Assert.Collection(reloaded.GetProperty("questions").EnumerateArray(),
                    second => Assert.Equal("second", second.GetProperty("field").GetProperty("fieldKey").GetString()),
                    first => Assert.Equal("question", first.GetProperty("field").GetProperty("fieldKey").GetString()));

                var publish = new AqPublishQuestionVersionRequest(draft.GetProperty("versionNo").GetInt64(),
                    "publish", null, null, null, ExpectedDraftRevision: reorderedRevision);
                using (var denied = await SendAsync(host.Client, HttpMethod.Post, versionsRoute, publish))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                using (var denied = await host.Client.GetAsync(workspacePublicationRoute))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                using (var anonymous = await guest.GetAsync(workspacePublicationRoute))
                    Assert.Equal(HttpStatusCode.Unauthorized, anonymous.StatusCode);

                Grant("survey.manage");
                await db.SaveChangesAsync();
                var available = await GetAsync(host.Client, workspaceRoute);
                Assert.True(Assert.Single(available.GetProperty("items").EnumerateArray())
                    .GetProperty("canPublishFirstVersion").GetBoolean());
                using (var stalePublish = await SendAsync(host.Client, HttpMethod.Post, versionsRoute,
                    publish with { ExpectedDraftRevision = originalRevision }))
                    Assert.Equal(HttpStatusCode.Conflict, stalePublish.StatusCode);

                var publication = await WriteAsync(host.Client, HttpMethod.Post, versionsRoute, publish, HttpStatusCode.Created);
                var versionId = publication.GetProperty("id").GetGuid();
                var unpublished = await GetAsync(host.Client, workspacePublicationRoute);
                Assert.Equal(0, unpublished.GetProperty("versionNo").GetInt64());
                Assert.False(unpublished.GetProperty("receptionOpen").GetBoolean());
                Assert.False(unpublished.GetProperty("hasActivePublicCode").GetBoolean());
                using (var missingRevision = await SendAsync(host.Client, HttpMethod.Put, workspacePublicationRoute,
                    new AqWorkspaceSurveyPublishRequest(versionId, null)))
                    Assert.Equal(HttpStatusCode.BadRequest, missingRevision.StatusCode);
                var workspacePublication = await WriteAsync(host.Client, HttpMethod.Put, workspacePublicationRoute,
                    new AqWorkspaceSurveyPublishRequest(versionId, 0));
                Assert.Equal(versionId, workspacePublication.GetProperty("formVersionId").GetGuid());
                Assert.True(workspacePublication.GetProperty("receptionOpen").GetBoolean());
                Assert.False(workspacePublication.GetProperty("hasActivePublicCode").GetBoolean());
                var publishedScope = Assert.IsType<AqWorkspaceSurveyPublication>(
                    workspacePublication.Deserialize<AqWorkspaceSurveyPublication>(JsonSerializerOptions.Web));
                Assert.Equal(versionId, publishedScope.FormVersionId);
                Assert.True(publishedScope.ReceptionOpen);
                Assert.Equal(workspacePublication.GetProperty("versionNo").GetInt64(), publishedScope.VersionNo);
                using (var staleWorkspacePublication = await SendAsync(host.Client, HttpMethod.Put, workspacePublicationRoute,
                    new AqWorkspaceSurveyPublishRequest(versionId, 0)))
                    Assert.Equal(HttpStatusCode.Conflict, staleWorkspacePublication.StatusCode);
                var codeRoute = workspacePublicationRoute + "/public-code/rotate";
                var issued = await WriteAsync(host.Client, HttpMethod.Post, codeRoute,
                    new AqChangeCodeRequest(publishedScope.VersionNo, null));
                var code = issued.GetProperty("entryRef").GetString();
                var issuedPublication = await GetAsync(host.Client, workspacePublicationRoute);
                Assert.True(issuedPublication.GetProperty("hasActivePublicCode").GetBoolean());
                var share = await GetAsync(host.Client, workspacePublicationRoute + "/qr-share");
                Assert.Equal($"/app/aq/surveys/{code}", new Uri(share.GetProperty("surveyUrl").GetString()!).AbsolutePath);
                Assert.StartsWith("iVBORw0KGgo", share.GetProperty("pngBase64").GetString());

                var publicRoute = $"/api/v1/public/surveys/{code}";
                var survey = await GetAsync(guest, publicRoute);
                Assert.Equal(versionId.ToString("D"), survey.GetProperty("versionRef").GetString());
                Assert.Equal("open", survey.GetProperty("receptionState").GetString());
                Assert.Equal("second", survey.GetProperty("fields")[0].GetProperty("fieldKey").GetString());
                var answer = new
                {
                    versionRef = survey.GetProperty("versionRef").GetString(),
                    schemaDigest = survey.GetProperty("schemaDigest").GetString(),
                    answers = new[] { new { fieldKey = "second", value = "Synthetic response" } }
                };
                var submissionRoute = publicRoute + "/submissions";
                const string submissionKey = "workspace-survey-first-response";
                using var accepted = await SendAsync(guest, HttpMethod.Post, submissionRoute, answer, submissionKey);
                Assert.Equal(HttpStatusCode.Created, accepted.StatusCode);
                var receptionRoute = workspacePublicationRoute + "/reception";
                var closed = await WriteAsync(host.Client, HttpMethod.Patch, receptionRoute,
                    new AqWorkspaceSurveyReceptionRequest(false, issued.GetProperty("versionNo").GetInt64()));
                Assert.Equal(versionId, closed.GetProperty("formVersionId").GetGuid());
                Assert.False(closed.GetProperty("receptionOpen").GetBoolean());
                Assert.True(closed.GetProperty("hasActivePublicCode").GetBoolean());
                Assert.Equal("manualStop", (await GetAsync(guest, publicRoute)).GetProperty("receptionReason").GetString());
                using (var replay = await SendAsync(guest, HttpMethod.Post, submissionRoute, answer, submissionKey))
                {
                    Assert.Equal(HttpStatusCode.Created, replay.StatusCode);
                    Assert.Equal(await accepted.Content.ReadAsStringAsync(), await replay.Content.ReadAsStringAsync());
                }
                using (var stopped = await SendAsync(guest, HttpMethod.Post, submissionRoute, answer, "workspace-survey-new-response"))
                    Assert.Equal(HttpStatusCode.Conflict, stopped.StatusCode);

                using (var foreign = AqPostgreSqlScenario.CreateGuestClient(host))
                {
                    var foreignRecipientId = host.ForeignRecipient.Id;
                    var foreignTenantId = await db.TenantUsers.Where(item => item.UserId == foreignRecipientId)
                        .Select(item => item.TenantId).SingleAsync();
                    var foreignSlug = await db.Tenants.Where(item => item.Id == foreignTenantId)
                        .Select(item => item.Slug).SingleAsync();
                    foreign.DefaultRequestHeaders.Add("X-Tenant-Slug", foreignSlug);
                    using var hiddenFromForeign = await foreign.GetAsync(publicRoute);
                    Assert.Equal(HttpStatusCode.NotFound, hiddenFromForeign.StatusCode);
                }
                var persistedResponse = await db.FormSubmissions.Include(item => item.Values).SingleAsync();
                Assert.Equal(versionId, persistedResponse.FormVersionId);
                Assert.NotNull(persistedResponse.WorkspaceSurveyPublicationId);
                Assert.Null(persistedResponse.SurveyTargetId);
                Assert.Equal("\"Synthetic response\"", Assert.Single(persistedResponse.Values).ValueJson);
                Assert.Single(await db.SubmissionIdempotencies.ToArrayAsync());

                var responseList = workspacePublicationRoute + $"/responses?versionId={versionId:D}";
                var responseSummary = workspacePublicationRoute + $"/summary?versionId={versionId:D}";
                using (var deniedResults = await host.Client.GetAsync(responseList))
                    Assert.Equal(HttpStatusCode.NotFound, deniedResults.StatusCode);
                var responseCatalogue = workspacePublicationRoute + "/response-catalogue";
                var responseDetail = workspacePublicationRoute + $"/responses/{persistedResponse.Id:D}";
                using (var deniedCatalogue = await host.Client.GetAsync(responseCatalogue))
                    Assert.Equal(HttpStatusCode.NotFound, deniedCatalogue.StatusCode);
                using (var deniedDetail = await host.Client.GetAsync(responseDetail))
                    Assert.Equal(HttpStatusCode.NotFound, deniedDetail.StatusCode);
                Grant("feedback.read.managed");
                await db.SaveChangesAsync();
                var results = await GetAsync(host.Client, responseList);
                var responseRow = Assert.Single(results.GetProperty("items").EnumerateArray());
                var responseAnswer = Assert.Single(responseRow.GetProperty("answers").EnumerateArray());
                Assert.Equal("Synthetic response", responseAnswer.GetProperty("value").GetString());
                var visibleDetail = await GetAsync(host.Client, responseDetail);
                Assert.Equal(persistedResponse.Id, visibleDetail.GetProperty("id").GetGuid());
                Assert.Equal(persistedResponse.SubmittedAtUtc, visibleDetail.GetProperty("submittedAt").GetDateTimeOffset());
                Assert.Equal(versionId, visibleDetail.GetProperty("versionId").GetGuid());
                Assert.Equal("submitted", visibleDetail.GetProperty("status").GetString());
                var detailAnswer = Assert.Single(visibleDetail.GetProperty("answers").EnumerateArray());
                Assert.Equal("Second question", detailAnswer.GetProperty("label").GetString());
                Assert.Equal("Synthetic response", detailAnswer.GetProperty("value").GetString());
                var typedDetail = Assert.IsType<AqWorkspaceResponseDetail>(
                    visibleDetail.Deserialize<AqWorkspaceResponseDetail>(JsonSerializerOptions.Web));
                var expectedVersionNo = publication.GetProperty("versionNo").GetInt32();
                Assert.Equal(persistedResponse.Id, typedDetail.Id);
                Assert.Equal(persistedResponse.SubmittedAtUtc, typedDetail.SubmittedAt);
                Assert.Equal(versionId, typedDetail.VersionId);
                Assert.Equal(expectedVersionNo, typedDetail.VersionNo);
                Assert.Equal("submitted", typedDetail.Status);
                var typedAnswer = Assert.Single(typedDetail.Answers);
                Assert.Equal("Second question", typedAnswer.Label);
                Assert.Equal("Synthetic response", typedAnswer.Value?.GetString());

                var catalogueJson = await GetAsync(host.Client, responseCatalogue);
                Assert.False(catalogueJson.TryGetProperty("nextCursor", out _));
                var catalogue = Assert.IsType<AqWorkspaceResponseCatalogue>(
                    catalogueJson.Deserialize<AqWorkspaceResponseCatalogue>(JsonSerializerOptions.Web));
                Assert.Equal(1, catalogue.Total);
                Assert.Equal(1, catalogue.MatchingTotal);
                Assert.Null(catalogue.NextCursor);
                var catalogueItem = Assert.Single(catalogue.Items);
                Assert.Equal(persistedResponse.Id, catalogueItem.Id);
                Assert.Equal(persistedResponse.SubmittedAtUtc, catalogueItem.SubmittedAt);
                Assert.Equal(versionId, catalogueItem.VersionId);
                Assert.Equal(expectedVersionNo, catalogueItem.VersionNo);
                Assert.Equal("submitted", catalogueItem.Status);

                Assert.Equal(1, (await GetAsync(host.Client, responseCatalogue + "?search=SYNTHETIC"))
                    .GetProperty("matchingTotal").GetInt64());
                Assert.Equal(0, (await GetAsync(host.Client, responseCatalogue + "?search=%25"))
                    .GetProperty("matchingTotal").GetInt64());
                Assert.Equal(1, (await GetAsync(host.Client, responseCatalogue + $"?search={persistedResponse.Id:D}"))
                    .GetProperty("matchingTotal").GetInt64());
                var boundary = Uri.EscapeDataString(persistedResponse.SubmittedAtUtc.ToString("O"));
                Assert.Equal(1, (await GetAsync(host.Client, responseCatalogue + $"?submittedFrom={boundary}"))
                    .GetProperty("matchingTotal").GetInt64());
                Assert.Equal(0, (await GetAsync(host.Client, responseCatalogue + $"?submittedBefore={boundary}"))
                    .GetProperty("matchingTotal").GetInt64());
                var responseText = responseAnswer.GetProperty("value").GetString();
                var responsePage = Assert.IsType<FeedbackPage<AqWorkspaceSurveyResponse>>(
                    results.Deserialize<FeedbackPage<AqWorkspaceSurveyResponse>>(JsonSerializerOptions.Web));
                var typedResponse = Assert.Single(responsePage.Items);
                Assert.Equal(persistedResponse.Id, typedResponse.Id);
                Assert.Equal(persistedResponse.SubmittedAtUtc, typedResponse.SubmittedAt);
                Assert.Equal(responseText, Assert.Single(typedResponse.Answers).Value?.GetString());

                var aggregate = await GetAsync(host.Client, responseSummary);
                var responseCount = aggregate.GetProperty("responses").GetInt64();
                var question = Assert.Single(aggregate.GetProperty("questions").EnumerateArray());
                var denominator = question.GetProperty("denominator").GetInt64();
                Assert.Equal(1, responseCount);
                Assert.Equal(1, denominator);
                var responseAggregate = Assert.IsType<AqWorkspaceSurveySummary>(
                    aggregate.Deserialize<AqWorkspaceSurveySummary>(JsonSerializerOptions.Web));
                Assert.Equal(responseCount, responseAggregate.Responses);
                Assert.Equal(denominator, Assert.Single(responseAggregate.Questions).Denominator);
                Assert.False(responseAggregate.CanExportAggregate);

                var day = Assert.Single(aggregate.GetProperty("trend").EnumerateArray());
                Assert.Equal(persistedResponse.SubmittedAtUtc.ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture),
                    day.GetProperty("dateUtc").GetString());
                Assert.Equal(1, day.GetProperty("responses").GetInt64());
                var futureSummary = responseSummary + "&submittedFrom=2100-01-01T00%3A00%3A00Z";
                var future = await GetAsync(host.Client, futureSummary);
                Assert.Equal(0, future.GetProperty("responses").GetInt64());
                Assert.Empty(future.GetProperty("trend").EnumerateArray());
                using (var invalidRange = await host.Client.GetAsync(responseSummary +
                    "&submittedFrom=2100-01-02T00%3A00%3A00Z&submittedBefore=2100-01-01T00%3A00%3A00Z"))
                    Assert.Equal(HttpStatusCode.BadRequest, invalidRange.StatusCode);

                Grant("feedback.export.aggregate");
                await db.SaveChangesAsync();
                var exportableAggregate = (await GetAsync(host.Client, responseSummary))
                    .Deserialize<AqWorkspaceSurveySummary>(JsonSerializerOptions.Web);
                Assert.True(Assert.IsType<AqWorkspaceSurveySummary>(exportableAggregate).CanExportAggregate);
                var filteredExportableAggregate = Assert.IsType<AqWorkspaceSurveySummary>(
                    (await GetAsync(host.Client, futureSummary)).Deserialize<AqWorkspaceSurveySummary>(JsonSerializerOptions.Web));
                Assert.Equal(0, filteredExportableAggregate.Responses);
                Assert.True(filteredExportableAggregate.CanExportAggregate);
                var exportCreate = workspacePublicationRoute + $"/exports?versionId={versionId:D}";
                var selection = new { mode = "aggregate", columns = new[] { "questionLabel", "responseCount" } };
                const string exportKey = "workspace-survey-aggregate-export";
                using var requestedExport = await SendAsync(host.Client, HttpMethod.Post, exportCreate, selection, exportKey);
                using var replayedExport = await SendAsync(host.Client, HttpMethod.Post, exportCreate, selection, exportKey);
                Assert.Equal(HttpStatusCode.Accepted, requestedExport.StatusCode);
                Assert.Equal(HttpStatusCode.Accepted, replayedExport.StatusCode);
                var requestReceipt = await requestedExport.Content.ReadAsStringAsync();
                Assert.Equal(requestReceipt, await replayedExport.Content.ReadAsStringAsync());
                using var exportReceipt = JsonDocument.Parse(requestReceipt);
                var exportId = exportReceipt.RootElement.GetProperty("data").GetProperty("exportRequestId").GetGuid();
                var exportRoute = workspacePublicationRoute + $"/exports/{exportId:D}";
                Assert.Equal("queued", (await GetAsync(host.Client, exportRoute)).GetProperty("state").GetString());
                var ready = await WriteAsync(host.Client, HttpMethod.Post, exportRoute + "/retry", new { });
                Assert.Equal("ready", ready.GetProperty("state").GetString());
                Assert.Equal(1, ready.GetProperty("attemptCount").GetInt32());
                var grant = await WriteAsync(host.Client, HttpMethod.Post, exportRoute + "/download-grants", new { },
                    HttpStatusCode.Created, "workspace-survey-download-grant");
                var exportContent = exportRoute + $"/download-grants/{grant.GetProperty("grantId").GetGuid():D}/content";
                using var csv = await host.Client.GetAsync(exportContent);
                Assert.Equal(HttpStatusCode.OK, csv.StatusCode);
                Assert.Equal("text/csv", csv.Content.Headers.ContentType!.MediaType);
                Assert.Equal("workspace-survey.csv", csv.Content.Headers.ContentDisposition!.FileName!.Trim('"'));
                var csvContent = await csv.Content.ReadAsStringAsync();
                Assert.Contains("Second question", csvContent);
                Assert.DoesNotContain("Synthetic response", csvContent);
                Assert.Single(await db.Set<SurveyFeedbackExportRequest>().ToArrayAsync());

                var renewedCode = await WriteAsync(host.Client, HttpMethod.Post, codeRoute,
                    new AqChangeCodeRequest(closed.GetProperty("versionNo").GetInt64(), null));
                using (var revokedLink = await guest.GetAsync(publicRoute))
                    Assert.Equal(HttpStatusCode.NotFound, revokedLink.StatusCode);
                using (var publishedMetadata = await SendAsync(host.Client, HttpMethod.Patch, metadataRoute,
                    metadata with { ExpectedTitle = "Workspace draft updated", ExpectedDescription = "Updated description",
                        Title = "Attempted publication edit" }))
                    Assert.Equal(HttpStatusCode.Conflict, publishedMetadata.StatusCode);
                var publishedCatalogue = await GetAsync(host.Client, workspaceRoute);
                Assert.False(Assert.Single(publishedCatalogue.GetProperty("items").EnumerateArray())
                    .GetProperty("canPublishFirstVersion").GetBoolean());
                var publishedForm = Assert.Single(publishedCatalogue.GetProperty("items").EnumerateArray());
                Assert.True(publishedForm.GetProperty("canEditPublishedMetadata").GetBoolean());
                var publishedEdit = new AqUpdateWorkspaceSurveyMetadataRequest(
                    "Workspace draft updated", "Updated description", "Renamed published Workspace survey", null,
                    ExpectedVersionNo: publishedForm.GetProperty("versionNo").GetInt64());
                using (var staleVersion = await SendAsync(host.Client, HttpMethod.Patch, metadataRoute,
                    publishedEdit with { ExpectedVersionNo = 1 }))
                    Assert.Equal(HttpStatusCode.Conflict, staleVersion.StatusCode);
                var editedMetadata = await WriteAsync(host.Client, HttpMethod.Patch, metadataRoute, publishedEdit);
                Assert.Equal(publishedEdit.Title, editedMetadata.GetProperty("title").GetString());
                Assert.Equal(publishedEdit.ExpectedVersionNo!.Value, editedMetadata.GetProperty("versionNo").GetInt64());
                using (var stalePublishedMetadata = await SendAsync(host.Client, HttpMethod.Patch, metadataRoute, publishedEdit))
                    Assert.Equal(HttpStatusCode.Conflict, stalePublishedMetadata.StatusCode);

                var active = await GetAsync(host.Client, questionsRoute);
                await WriteAsync(host.Client, HttpMethod.Put, questionsRoute,
                    new AqReplaceQuestionDraftRequest(active.GetProperty("revision").GetInt64(), null, Archive: true));
                var restored = await WriteAsync(host.Client, HttpMethod.Put, questionsRoute,
                    new AqReplaceQuestionDraftRequest(0, null, RestoreFromVersionId: versionId));
                var revision = restored.GetProperty("revision").GetInt64();
                var editedQuestion = new AqFormField("question", "Edited question", "text", true, null,
                    new SurveyFieldConstraints(MinLength: 5));
                var edited = await WriteAsync(host.Client, HttpMethod.Put, questionsRoute,
                    new AqReplaceQuestionDraftRequest(revision, [editedQuestion]));
                Assert.True(edited.GetProperty("revision").GetInt64() > revision);
                using (var stale = await SendAsync(host.Client, HttpMethod.Put, questionsRoute,
                    new AqReplaceQuestionDraftRequest(revision, [editedQuestion])))
                    Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);

                var saved = await GetAsync(host.Client, questionsRoute);
                var savedField = Assert.Single(saved.GetProperty("questions").EnumerateArray()).GetProperty("field");
                Assert.Equal("Edited question", savedField.GetProperty("label").GetString());
                Assert.Equal(5, savedField.GetProperty("constraints").GetProperty("minLength").GetInt32());
                var preserved = await GetAsync(host.Client, formRoute + $"/versions/{versionId:D}");
                Assert.Collection(preserved.GetProperty("fields").EnumerateArray(),
                    second =>
                    {
                        Assert.Equal("second", second.GetProperty("fieldKey").GetString());
                        Assert.Equal("Second question", second.GetProperty("label").GetString());
                        Assert.True(second.GetProperty("required").GetBoolean());
                    },
                    first =>
                    {
                        Assert.Equal("question", first.GetProperty("fieldKey").GetString());
                        Assert.Equal("Original question", first.GetProperty("label").GetString());
                        Assert.False(first.GetProperty("required").GetBoolean());
                    });

                var nextQuestionPublication = new AqPublishQuestionVersionRequest(
                    Assert.Single(publishedCatalogue.GetProperty("items").EnumerateArray()).GetProperty("versionNo").GetInt64(),
                    "publish", null, null, null, ExpectedDraftRevision: saved.GetProperty("revision").GetInt64());
                using (var unreviewed = await SendAsync(host.Client, HttpMethod.Post, versionsRoute, nextQuestionPublication))
                    Assert.Equal(HttpStatusCode.Conflict, unreviewed.StatusCode);
                var nextQuestions = await WriteAsync(host.Client, HttpMethod.Post, versionsRoute,
                    nextQuestionPublication with { ChangeReason = "Synthetic questions changed for the next version." },
                    HttpStatusCode.Created);
                var nextVersionId = nextQuestions.GetProperty("id").GetGuid();
                var publicationRevision = (await GetAsync(host.Client, workspacePublicationRoute)).GetProperty("versionNo").GetInt64();
                var nextWorkspacePublication = await WriteAsync(host.Client, HttpMethod.Put, workspacePublicationRoute,
                    new AqWorkspaceSurveyPublishRequest(nextVersionId, publicationRevision));
                Assert.False(nextWorkspacePublication.GetProperty("receptionOpen").GetBoolean());
                Assert.Equal(nextVersionId, nextWorkspacePublication.GetProperty("formVersionId").GetGuid());
                Assert.Equal(1, (await GetAsync(host.Client, responseSummary)).GetProperty("responses").GetInt64());
                Assert.Equal(0, (await GetAsync(host.Client,
                    workspacePublicationRoute + $"/summary?versionId={nextVersionId:D}")).GetProperty("responses").GetInt64());

                await WriteAsync(host.Client, HttpMethod.Post, "/api/v1/core/forms",
                    new AqCreateFormRequest(new("workspace", host.Workspace.Id), "survey", "Second draft", "Published Workspace instructions"), HttpStatusCode.Created);
                var filtered = await GetAsync(host.Client, workspaceRoute + "?search=PUBLISHED&state=published");
                Assert.Equal(draft.GetProperty("id").GetGuid(),
                    Assert.Single(filtered.GetProperty("items").EnumerateArray()).GetProperty("id").GetGuid());
                var draftMatches = await GetAsync(host.Client, workspaceRoute + "?search=workspace&state=draft");
                Assert.Equal("Second draft",
                    Assert.Single(draftMatches.GetProperty("items").EnumerateArray()).GetProperty("title").GetString());
                var firstPage = await GetAsync(host.Client, workspaceRoute + "?search=published&pageSize=1");
                var next = Uri.EscapeDataString(firstPage.GetProperty("nextCursor").GetString()!);
                var secondPage = await GetAsync(host.Client, workspaceRoute + $"?search=published&pageSize=1&cursor={next}");
                Assert.NotEqual(Assert.Single(firstPage.GetProperty("items").EnumerateArray()).GetProperty("id").GetGuid(),
                    Assert.Single(secondPage.GetProperty("items").EnumerateArray()).GetProperty("id").GetGuid());
                using (var mismatch = await host.Client.GetAsync(workspaceRoute + $"?search=published&state=draft&cursor={next}"))
                    Assert.Equal(HttpStatusCode.BadRequest, mismatch.StatusCode);

                var recipient = await db.Users.SingleAsync(user => user.Id == host.Recipient.Id);
                await using (var credentialScope = host.Services.CreateAsyncScope())
                    recipient.PasswordHash = credentialScope.ServiceProvider.GetRequiredService<IPasswordHasher>()
                        .HashPassword(AdmissionHost.Password);
                var recipientMembership = await db.WorkspaceMembers.SingleAsync(row =>
                    row.WorkspaceId == host.Workspace.Id && row.UserId == host.Recipient.Id);
                recipientMembership.Role = WorkspaceRole.Admin;
                db.Set<CapabilityGrant>().Add(new CapabilityGrant
                {
                    TenantId = host.Tenant.Id,
                    SubjectUserId = host.Recipient.Id,
                    GrantedByUserId = host.Actor.Id,
                    CapabilityKey = "survey.questions.edit",
                    ScopeType = CapabilityScopeType.Workspace,
                    ScopeId = host.Workspace.Id,
                    GrantedAt = DateTimeOffset.UtcNow.AddMinutes(-1)
                });
                await db.SaveChangesAsync();

                using var otherAuthor = AqPostgreSqlScenario.CreateGuestClient(host);
                otherAuthor.DefaultRequestHeaders.Add("X-Tenant-Slug", host.Tenant.Slug);
                using (var login = await AdmissionHost.PostAsync(otherAuthor, "/api/auth/login",
                           new LoginRequest(host.Recipient.Email, AdmissionHost.Password)))
                    Assert.Equal(HttpStatusCode.OK, login.StatusCode);
                var otherDraft = await WriteAsync(otherAuthor, HttpMethod.Post, "/api/v1/core/forms",
                    new AqCreateFormRequest(new("workspace", host.Workspace.Id), "survey", "Workspace draft by second actor", null),
                    HttpStatusCode.Created);
                var otherId = otherDraft.GetProperty("id").GetGuid();

                var allRows = (await GetAsync(host.Client, workspaceRoute)).GetProperty("items").EnumerateArray().ToArray();
                Assert.Equal(3, allRows.Length);
                var otherRow = Assert.Single(allRows, row => row.GetProperty("id").GetGuid() == otherId);
                Assert.False(otherRow.GetProperty("createdByCurrentActor").GetBoolean());
                Assert.False(otherRow.TryGetProperty("createdByUserId", out _));
                var createdAt = otherRow.GetProperty("createdAtUtc").GetDateTimeOffset();
                Assert.Equal(TimeSpan.Zero, createdAt.Offset);
                Assert.Equal((await db.Set<FormDefinition>().SingleAsync(row => row.Id == otherId)).CreatedAt, createdAt);

                var myFirstPage = await GetAsync(host.Client, workspaceRoute + "?createdByMe=true&search=workspace&pageSize=1");
                var myCursor = Uri.EscapeDataString(myFirstPage.GetProperty("nextCursor").GetString()!);
                var mySecondPage = await GetAsync(host.Client, workspaceRoute + $"?createdByMe=true&search=workspace&pageSize=1&cursor={myCursor}");
                var myRows = myFirstPage.GetProperty("items").EnumerateArray().Concat(mySecondPage.GetProperty("items").EnumerateArray()).ToArray();
                Assert.Equal(2, myRows.Length);
                Assert.All(myRows, row =>
                {
                    Assert.True(row.GetProperty("createdByCurrentActor").GetBoolean());
                    Assert.NotEqual(otherId, row.GetProperty("id").GetGuid());
                });
                using (var wrongActor = await otherAuthor.GetAsync(workspaceRoute + $"?createdByMe=true&search=workspace&cursor={myCursor}"))
                    Assert.Equal(HttpStatusCode.BadRequest, wrongActor.StatusCode);
                using (var wrongFilter = await host.Client.GetAsync(workspaceRoute + $"?search=workspace&cursor={myCursor}"))
                    Assert.Equal(HttpStatusCode.BadRequest, wrongFilter.StatusCode);
                var otherMine = await GetAsync(otherAuthor, workspaceRoute + "?createdByMe=true");
                Assert.Equal(otherId, Assert.Single(otherMine.GetProperty("items").EnumerateArray()).GetProperty("id").GetGuid());
                var reopenedReception = await WriteAsync(host.Client, HttpMethod.Patch, receptionRoute,
                    new AqWorkspaceSurveyReceptionRequest(true, nextWorkspacePublication.GetProperty("versionNo").GetInt64()));
                var nextPublicRoute = $"/api/v1/public/surveys/{renewedCode.GetProperty("entryRef").GetString()}";
                var latestPublic = await GetAsync(guest, nextPublicRoute);
                Assert.Equal(nextVersionId.ToString("D"), latestPublic.GetProperty("versionRef").GetString());
                var latestAnswer = new
                {
                    versionRef = latestPublic.GetProperty("versionRef").GetString(),
                    schemaDigest = latestPublic.GetProperty("schemaDigest").GetString(),
                    answers = new[] { new { fieldKey = "question", value = "Racing synthetic response" } }
                };
                using (var acceptedNextVersion = await SendAsync(guest, HttpMethod.Post, nextPublicRoute + "/submissions",
                           latestAnswer, "workspace-survey-next-version-response"))
                    Assert.Equal(HttpStatusCode.Created, acceptedNextVersion.StatusCode);
                var closing = WriteAsync(host.Client, HttpMethod.Patch, receptionRoute,
                    new AqWorkspaceSurveyReceptionRequest(false, reopenedReception.GetProperty("versionNo").GetInt64()));
                var submitting = SendAsync(guest, HttpMethod.Post, nextPublicRoute + "/submissions",
                    latestAnswer, "workspace-survey-concurrent-response");
                await Task.WhenAll(closing, submitting);
                Assert.False((await closing).GetProperty("receptionOpen").GetBoolean());
                using var racingResponse = await submitting;
                Assert.Contains(racingResponse.StatusCode, new[] { HttpStatusCode.Created, HttpStatusCode.Conflict });
                using var rejectedAfterClose = await SendAsync(guest, HttpMethod.Post, nextPublicRoute + "/submissions",
                    latestAnswer, "workspace-survey-after-concurrent-close");
                Assert.Equal(HttpStatusCode.Conflict, rejectedAfterClose.StatusCode);
                Assert.Equal(racingResponse.StatusCode == HttpStatusCode.Created ? 2 : 1,
                    await db.FormSubmissions.CountAsync(row => row.FormVersionId == nextVersionId));
                Assert.Equal(1, await db.FormSubmissions.CountAsync(row => row.FormVersionId == versionId));

                var oldestPage = await GetAsync(host.Client, responseCatalogue + "?order=oldest&pageSize=1");
                Assert.Equal(Assert.Single(oldestPage.GetProperty("items").EnumerateArray()).GetProperty("id").GetGuid(),
                    persistedResponse.Id);
                var oldestCursor = Uri.EscapeDataString(oldestPage.GetProperty("nextCursor").GetString()!);
                var nextCataloguePage = await GetAsync(host.Client,
                    responseCatalogue + $"?order=oldest&pageSize=1&cursor={oldestCursor}");
                Assert.Equal(nextVersionId,
                    Assert.Single(nextCataloguePage.GetProperty("items").EnumerateArray()).GetProperty("versionId").GetGuid());
                var latestCatalogue = await GetAsync(host.Client, responseCatalogue + $"?versionId={nextVersionId:D}");
                Assert.Equal(racingResponse.StatusCode == HttpStatusCode.Created ? 2 : 1,
                    latestCatalogue.GetProperty("matchingTotal").GetInt64());
                Assert.Equal(racingResponse.StatusCode == HttpStatusCode.Created ? 3 : 2,
                    latestCatalogue.GetProperty("total").GetInt64());
                using (var invalidCursor = await host.Client.GetAsync(responseCatalogue + $"?cursor={oldestCursor}"))
                    Assert.Equal(HttpStatusCode.BadRequest, invalidCursor.StatusCode);

                var hide = new AnswerVisibilityDecision
                {
                    TenantId = host.Tenant.Id, FormSubmissionValueId = Assert.Single(persistedResponse.Values).Id
                };
                hide.Decide(true, host.Actor.Id, "Hide synthetic historical answer", expectedVersionNo: 1);
                db.Set<AnswerVisibilityDecision>().Add(hide);
                await db.SaveChangesAsync();
                Assert.Empty((await GetAsync(host.Client, responseDetail)).GetProperty("answers").EnumerateArray());
                var hiddenBySearch = await GetAsync(host.Client, responseCatalogue + $"?versionId={versionId:D}&search=synthetic");
                Assert.Equal(0, hiddenBySearch.GetProperty("matchingTotal").GetInt64());
                var hiddenByQuestion = await GetAsync(host.Client,
                    responseCatalogue + $"?versionId={versionId:D}&questionKey={responseAnswer.GetProperty("fieldKey").GetString()}");
                Assert.Equal(0, hiddenByQuestion.GetProperty("matchingTotal").GetInt64());

                var managementGrant = await db.Set<CapabilityGrant>().SingleAsync(item =>
                    item.SubjectUserId == host.Actor.Id && item.ScopeId == host.Workspace.Id &&
                    item.CapabilityKey == "survey.manage");
                managementGrant.RevokedAt = DateTimeOffset.UtcNow;
                await db.SaveChangesAsync();
                var currentForm = await GetAsync(host.Client, workspaceRoute + "/" + draft.GetProperty("id").GetGuid().ToString("D"));
                Assert.False(currentForm.GetProperty("canEditPublishedMetadata").GetBoolean());
                using (var deniedPublishedEdit = await SendAsync(host.Client, HttpMethod.Patch, metadataRoute,
                    publishedEdit with { ExpectedTitle = publishedEdit.Title, ExpectedDescription = null, Title = "Denied rename" }))
                    Assert.Equal(HttpStatusCode.NotFound, deniedPublishedEdit.StatusCode);

                Assert.False(await db.ActivityEvents.AnyAsync());
                var readGrant = await db.Set<CapabilityGrant>().SingleAsync(item => item.CapabilityKey == "feedback.read.managed");
                readGrant.RevokedAt = DateTimeOffset.UtcNow;
                await db.SaveChangesAsync();
                using (var revoked = await host.Client.GetAsync(workspacePublicationRoute))
                    Assert.Equal(HttpStatusCode.NotFound, revoked.StatusCode);
                using (var revokedResults = await host.Client.GetAsync(responseSummary))
                    Assert.Equal(HttpStatusCode.NotFound, revokedResults.StatusCode);
                using (var revokedCatalogue = await host.Client.GetAsync(responseCatalogue))
                    Assert.Equal(HttpStatusCode.NotFound, revokedCatalogue.StatusCode);
                using (var revokedDetail = await host.Client.GetAsync(responseDetail))
                    Assert.Equal(HttpStatusCode.NotFound, revokedDetail.StatusCode);
                using (var revokedExport = await host.Client.GetAsync(exportContent))
                    Assert.Equal(HttpStatusCode.NotFound, revokedExport.StatusCode);
                using var outside = await host.Client.GetAsync($"/api/v1/core/workspaces/{Guid.NewGuid():D}/survey-forms");
                Assert.Equal(HttpStatusCode.NotFound, outside.StatusCode);
            });

    [PostgreSqlFact]
    public Task WorkspaceSectionsShareTheDraftRevisionAndRemainPinnedToTheirPublication() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var host = await AdmissionHost.CreateAsync(database, configurationOverrides:
                    new Dictionary<string, string?> { ["AQ:EnableQuestionDraftArchival"] = "true" });
                await host.LoginAsync();
                await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                var membership = await db.WorkspaceMembers.SingleAsync(row =>
                    row.WorkspaceId == host.Workspace.Id && row.UserId == host.Actor.Id);
                membership.Role = WorkspaceRole.Admin;
                foreach (var capability in new[] { "survey.questions.edit", "survey.manage" })
                    db.Set<CapabilityGrant>().Add(new CapabilityGrant
                    {
                        TenantId = host.Tenant.Id, SubjectUserId = host.Actor.Id, GrantedByUserId = host.Actor.Id,
                        CapabilityKey = capability, ScopeType = CapabilityScopeType.Workspace, ScopeId = host.Workspace.Id,
                        GrantedAt = DateTimeOffset.UtcNow.AddMinutes(-1)
                    });
                await db.SaveChangesAsync();

                var form = await WriteAsync(host.Client, HttpMethod.Post, "/api/v1/core/forms",
                    new AqCreateFormRequest(new("workspace", host.Workspace.Id), "survey", "Section draft", null),
                    HttpStatusCode.Created);
                var formRoute = $"/api/v1/core/forms/{form.GetProperty("id").GetGuid():D}";
                var draftRoute = formRoute + "/question-draft";
                var versionsRoute = formRoute + "/versions";
                var overview = new SurveySection("overview", "Overview", new SurveyLabelTranslations(Ja: "概要"));
                var details = new SurveySection("details", "Details");
                var field = new AqFormField("first", "First question", "text", true, null,
                    new SurveyFieldConstraints(Section: overview));
                var second = field with
                {
                    FieldKey = "second", Label = "Second question", Constraints = new SurveyFieldConstraints(Section: details)
                };
                var initial = new AqReplaceQuestionDraftRequest(0, [field], Sections: [overview, details]);
                using var guest = AqPostgreSqlScenario.CreateGuestClient(host);
                guest.DefaultRequestHeaders.Add("X-Tenant-Slug", host.Tenant.Slug);
                using (var denied = await SendAsync(guest, HttpMethod.Put, draftRoute, initial))
                    Assert.Equal(HttpStatusCode.Unauthorized, denied.StatusCode);
                using (var invalid = await SendAsync(host.Client, HttpMethod.Put, draftRoute,
                    initial with { Sections = [overview, null!] }))
                    Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
                using (var invalid = await SendAsync(host.Client, HttpMethod.Put, draftRoute,
                    initial with { Sections = [overview, details with { Label = null! }] }))
                    Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
                var saved = await WriteAsync(host.Client, HttpMethod.Put, draftRoute, initial);
                var revision = saved.GetProperty("revision").GetInt64();
                var reloaded = await GetAsync(host.Client, draftRoute);
                Assert.Equal("概要", reloaded.GetProperty("sections")[0].GetProperty("labelTranslations")
                    .GetProperty("ja").GetString());
                Assert.Equal("details", reloaded.GetProperty("sections")[1].GetProperty("sectionKey").GetString());
                var publish = new AqPublishQuestionVersionRequest(form.GetProperty("versionNo").GetInt64(),
                    "publish", null, null, null, ExpectedDraftRevision: revision);
                using (var empty = await SendAsync(host.Client, HttpMethod.Post, versionsRoute, publish))
                    Assert.Equal(HttpStatusCode.BadRequest, empty.StatusCode);

                var reordered = new AqReplaceQuestionDraftRequest(revision, [second, field], Sections: [details, overview]);
                var competing = new AqReplaceQuestionDraftRequest(revision, [field, second], Sections: [overview, details]);
                var concurrent = await Task.WhenAll(SendAsync(host.Client, HttpMethod.Put, draftRoute, reordered),
                    SendAsync(host.Client, HttpMethod.Put, draftRoute, competing));
                using var firstResult = concurrent[0];
                using var secondResult = concurrent[1];
                Assert.Single(concurrent, result => result.StatusCode == HttpStatusCode.OK);
                Assert.Single(concurrent, result => result.StatusCode == HttpStatusCode.Conflict);
                var winner = await GetAsync(host.Client, draftRoute);
                var expectedFirst = firstResult.IsSuccessStatusCode ? "details" : "overview";
                Assert.Equal(expectedFirst, winner.GetProperty("sections")[0].GetProperty("sectionKey").GetString());
                var winnerRevision = winner.GetProperty("revision").GetInt64();

                using (var stale = await SendAsync(host.Client, HttpMethod.Post, versionsRoute, publish))
                    Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);
                var version = await WriteAsync(host.Client, HttpMethod.Post, versionsRoute,
                    publish with { ExpectedDraftRevision = winnerRevision }, HttpStatusCode.Created);
                var versionId = version.GetProperty("id").GetGuid();
                var current = await GetAsync(host.Client, draftRoute);
                await WriteAsync(host.Client, HttpMethod.Put, draftRoute,
                    new AqReplaceQuestionDraftRequest(current.GetProperty("revision").GetInt64(), null, Archive: true));
                var restored = await WriteAsync(host.Client, HttpMethod.Put, draftRoute,
                    new AqReplaceQuestionDraftRequest(0, null, RestoreFromVersionId: versionId));
                Assert.Equal(expectedFirst, restored.GetProperty("sections")[0].GetProperty("sectionKey").GetString());
                var restoredRevision = restored.GetProperty("revision").GetInt64();
                using (var destructive = await SendAsync(host.Client, HttpMethod.Put, draftRoute,
                    new AqReplaceQuestionDraftRequest(restoredRevision, [second], Sections: [details])))
                    Assert.Equal(HttpStatusCode.BadRequest, destructive.StatusCode);
                await WriteAsync(host.Client, HttpMethod.Put, draftRoute,
                    new AqReplaceQuestionDraftRequest(restoredRevision, [second, field with { Constraints = second.Constraints }],
                        Sections: [details]));
                var historical = await GetAsync(host.Client, versionsRoute + $"/{versionId:D}");
                Assert.Equal(expectedFirst, historical.GetProperty("fields")[0].GetProperty("constraints")
                    .GetProperty("section").GetProperty("sectionKey").GetString());
                Assert.Equal(2, historical.GetProperty("fields").EnumerateArray().Select(item => item.GetProperty("constraints")
                    .GetProperty("section").GetProperty("sectionKey").GetString()).Distinct().Count());
            });

    [PostgreSqlFact]
    public Task BranchPreviewBindsTheReviewedDraftAndNeverWritesLiveResponses() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            const string core = "/api/v1/core";
            await host.LoginAsync();
            await GrantOperatorAsync(database, host, project);
            var form = await WriteAsync(host.Client, HttpMethod.Post, core + "/forms",
                new AqCreateFormRequest(new("project", project.Id), "survey", "Synthetic branch preview", null),
                HttpStatusCode.Created);
            var formId = form.GetProperty("id").GetGuid();
            var formRoute = $"{core}/forms/{formId:D}";
            var draftRoute = formRoute + "/question-draft";
            var fields = new[]
            {
                new AqFormField("continue", "Continue", "boolean", false, null, null),
                new AqFormField("score", "Score", "number", true, null, null),
                new AqFormField("details", "Details", "text", true, null, new(Section: new("details", "Details")))
            };
            var draftWithoutSections = await WriteAsync(host.Client, HttpMethod.Put, draftRoute,
                new AqReplaceQuestionDraftRequest(0, [fields[0], fields[1], fields[2] with { Constraints = null }]));
            var revisionWithoutSections = draftWithoutSections.GetProperty("revision").GetInt64();
            using var layout = JsonDocument.Parse("""
                {"version":1,"questions":[
                  {"fieldKey":"continue","transitions":[
                    {"condition":{"kind":"comparison","fieldKey":"continue","comparison":"equal","operand":false},
                     "destination":{"kind":"complete"}}
                  ]},
                  {"fieldKey":"score","transitions":[
                    {"condition":{"kind":"comparison","fieldKey":"score","comparison":"atMost","operand":0},
                     "destination":{"kind":"complete"}}
                  ]},
                  {"fieldKey":"details","sectionKey":"details","transitions":[]}
                ]}
                """);
            var previewRoute = draftRoute + "/branch-preview";
            using (var inventedSection = await SendAsync(host.Client, HttpMethod.Post, previewRoute,
                new AqBranchPreviewRequest(revisionWithoutSections, layout.RootElement)))
            {
                Assert.Equal(HttpStatusCode.BadRequest, inventedSection.StatusCode);
                Assert.Contains("must match its field section", await inventedSection.Content.ReadAsStringAsync());
            }
            var draft = await WriteAsync(host.Client, HttpMethod.Put, draftRoute,
                new AqReplaceQuestionDraftRequest(revisionWithoutSections, fields));
            var revision = draft.GetProperty("revision").GetInt64();
            var request = new AqBranchPreviewRequest(revision, layout.RootElement, [Answer("continue", false)]);
            using var guest = AqPostgreSqlScenario.CreateGuestClient(host);
            guest.DefaultRequestHeaders.Add("X-Tenant-Slug", host.Tenant.Slug);
            using (var denied = await SendAsync(guest, HttpMethod.Post, previewRoute, request))
                Assert.Equal(HttpStatusCode.Unauthorized, denied.StatusCode);
            using (var stale = await SendAsync(host.Client, HttpMethod.Post, previewRoute, request with { ExpectedDraftRevision = revision + 1 }))
                Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);
            using (var malformed = await SendAsync(host.Client, HttpMethod.Post, previewRoute,
                request with { Layout = JsonSerializer.SerializeToElement(new { version = 1, questions = Array.Empty<string>() }) }))
                Assert.Equal(HttpStatusCode.BadRequest, malformed.StatusCode);
            var nullLayout = JsonSerializer.SerializeToElement<object?>(null);
            var invalidLayout = JsonSerializer.SerializeToElement(Array.Empty<object>());
            foreach (var invalidRequest in new[]
            {
                request with { Layout = nullLayout },
                request with { Layout = invalidLayout },
                request with { ExpectedCommonVersionId = Guid.NewGuid() }
            })
            {
                using var invalid = await SendAsync(host.Client, HttpMethod.Post, previewRoute, invalidRequest);
                Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
            }
            await AssertPathAsync(previewRoute, request with { Answers = [] }, [], "empty");
            await AssertPathAsync(previewRoute, request, ["continue"]);
            await AssertPathAsync(previewRoute, request with { Answers = [Answer("score", 0)] }, ["continue", "score"]);
            await AssertPathAsync(previewRoute, request with { Answers = [Answer("score", 1)] }, ["continue", "score", "details"], "required");
            await AssertPathAsync(previewRoute, request with { Answers = [Answer("score", 0), Answer("details", "Skipped")] },
                ["continue", "score"], "outsidePath");
            Assert.Equal(revision, (await GetAsync(host.Client, draftRoute)).GetProperty("revision").GetInt64());

            var common = await WriteAsync(host.Client, HttpMethod.Post, formRoute + "/versions",
                new AqPublishQuestionVersionRequest(form.GetProperty("versionNo").GetInt64(),
                    "publish", null, null, null, ExpectedDraftRevision: revision), HttpStatusCode.Created);
            var commonId = common.GetProperty("id").GetGuid();
            var eventRoute = $"{core}/events/{activity.Id:D}";
            await WriteAsync(host.Client, HttpMethod.Patch, eventRoute + "/feedback-settings", new
            {
                expectedVersionNo = 1, startAt = activity.StartsAt, endAt = activity.EndsAt, timeZone = "UTC"
            });
            var presentation = await CreatePresentationAsync(host.Client, eventRoute, activity, "Synthetic branching presentation");
            var campaign = await WriteAsync(host.Client, HttpMethod.Post, eventRoute + "/survey-campaigns",
                new { formDefinitionId = formId }, HttpStatusCode.Created);
            var target = await WriteAsync(host.Client, HttpMethod.Post,
                $"{core}/survey-campaigns/{campaign.GetProperty("id").GetGuid():D}/targets", new
                {
                    presentationId = presentation.GetProperty("presentation").GetProperty("id").GetGuid(),
                    commonVersionId = commonId,
                    settings = new { enabled = true, resultsStopped = false }
                }, HttpStatusCode.Created);
            var targetDraft = $"{core}/survey-targets/{target.GetProperty("id").GetGuid():D}/question-draft";
            var reflection = new AqFormField("reflection", "Reflection", "text", true, null,
                new(Section: new("reflection-section", "Reflection")));
            var supplemental = await WriteAsync(host.Client, HttpMethod.Put, targetDraft,
                new AqReplaceQuestionDraftRequest(0, [reflection]));
            JsonElement TargetLayout(string sectionKey) => JsonSerializer.SerializeToElement(new
            {
                version = 1,
                questions = layout.RootElement.GetProperty("questions").EnumerateArray().Append(JsonSerializer.SerializeToElement(
                    new { fieldKey = "reflection", sectionKey, transitions = Array.Empty<object>() })).ToArray()
            });
            var targetRequest = new AqBranchPreviewRequest(supplemental.GetProperty("revision").GetInt64(), TargetLayout("reflection-section"),
                [Answer("score", 2), Answer("details", "Reached")], commonId);
            var targetPreview = targetDraft + "/branch-preview";
            foreach (var invalidRequest in new[]
            {
                targetRequest with { Layout = default },
                targetRequest with { Layout = nullLayout },
                targetRequest with { ExpectedCommonVersionId = null }
            })
            {
                using var invalid = await SendAsync(host.Client, HttpMethod.Post, targetPreview, invalidRequest);
                Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
            }
            using (var missingVersion = await SendAsync(host.Client, HttpMethod.Post, targetPreview, new
            {
                expectedDraftRevision = targetRequest.ExpectedDraftRevision,
                layout = targetRequest.Layout
            }))
                Assert.Equal(HttpStatusCode.BadRequest, missingVersion.StatusCode);
            using (var wrongCommon = await SendAsync(host.Client, HttpMethod.Post, targetPreview,
                targetRequest with { ExpectedCommonVersionId = Guid.NewGuid() }))
                Assert.Equal(HttpStatusCode.Conflict, wrongCommon.StatusCode);
            await AssertPathAsync(targetPreview, targetRequest, ["continue", "score", "details", "reflection"], "required");
            var colliding = await WriteAsync(host.Client, HttpMethod.Put, targetDraft,
                new AqReplaceQuestionDraftRequest(targetRequest.ExpectedDraftRevision, [reflection with
                {
                    Constraints = new(Section: new("details", "Separate presentation section"))
                }], Sections: [new("details", "Separate presentation section")]));
            using (var ambiguousSection = await SendAsync(host.Client, HttpMethod.Post, targetPreview,
                targetRequest with { ExpectedDraftRevision = colliding.GetProperty("revision").GetInt64(), Layout = TargetLayout("details") }))
            {
                Assert.Equal(HttpStatusCode.BadRequest, ambiguousSection.StatusCode);
                Assert.Contains("A section key cannot be shared", await ambiguousSection.Content.ReadAsStringAsync());
            }
            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            Assert.Empty(await db.Set<FormSubmission>().ToListAsync());
            Assert.Empty(await db.Set<SubmissionIdempotency>().ToListAsync());
            Assert.DoesNotContain(await db.Set<PublishedSurveySchema>().ToListAsync(), row => row.BranchSnapshotJson is not null);

            async Task AssertPathAsync(string route, AqBranchPreviewRequest input, string[] expected, string? error = null)
            {
                var result = await WriteAsync(host.Client, HttpMethod.Post, route, input);
                Assert.Equal(expected, result.GetProperty("reachedFields").EnumerateArray().Select(field => field.GetString()));
                Assert.Equal(error, result.TryGetProperty("error", out var actual) ? actual.GetString() : null);
            }
        });

    private static AqPublicAnswerInput Answer<T>(string key, T value) => new(key, JsonSerializer.SerializeToElement(value));

    [PostgreSqlFact]
    public Task CommonBranchRulesStayProtectedAndBlockLinearPublicationUntilExplicitlyCleared() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            const string forms = "/api/v1/core/forms";
            await host.LoginAsync();
            await GrantOperatorAsync(database, host, project);
            var form = await WriteAsync(host.Client, HttpMethod.Post, forms,
                new AqCreateFormRequest(new("project", project.Id), "survey", "Synthetic stored branch", null),
                HttpStatusCode.Created);
            var formId = form.GetProperty("id").GetGuid();
            var formRoute = $"{forms}/{formId:D}";
            var versions = formRoute + "/versions";
            var draftRoute = formRoute + "/question-draft";
            AqFormField[] fields =
            [
                new("first", "Continue", "boolean", false, null, null),
                new("details", "Details", "text", true, null, null)
            ];
            var previous = await WriteAsync(host.Client, HttpMethod.Post, versions,
                new AqPublishQuestionVersionRequest(form.GetProperty("versionNo").GetInt64(),
                    "publish", fields, null, null), HttpStatusCode.Created);
            var versionBefore = previous.GetProperty("versionNo").GetInt64() + 1;
            var priorId = previous.GetProperty("id").GetGuid();
            var legacyDraft = await WriteAsync(host.Client, HttpMethod.Put, draftRoute, new AqReplaceQuestionDraftRequest(0, fields));
            var oldRevision = legacyDraft.GetProperty("revision").GetInt64();
            Assert.False(legacyDraft.TryGetProperty("branch", out _));
            using var source = JsonDocument.Parse("""
                [{"fieldKey":"first","transitions":[
                  {"condition":{"kind":"comparison","fieldKey":"first","comparison":"equal","operand":false},
                   "destination":{"kind":"complete"}}
                ]}]
                """);
            var save = new AqReplaceQuestionDraftRequest(oldRevision, fields, Branch: new(source.RootElement));

            using var guest = AqPostgreSqlScenario.CreateGuestClient(host);
            guest.DefaultRequestHeaders.Add("X-Tenant-Slug", host.Tenant.Slug);
            using (var denied = await SendAsync(guest, HttpMethod.Put, draftRoute, save))
                Assert.Equal(HttpStatusCode.Unauthorized, denied.StatusCode);
            using (var denied = await guest.GetAsync(draftRoute))
                Assert.Equal(HttpStatusCode.Unauthorized, denied.StatusCode);
            using (var empty = await SendAsync(host.Client, HttpMethod.Put, draftRoute,
                save with { Branch = new(JsonSerializer.SerializeToElement(Array.Empty<object>())) }))
                Assert.Equal(HttpStatusCode.BadRequest, empty.StatusCode);
            using (var malformedRule = JsonDocument.Parse("""
                [{"fieldKey":"first","sectionKey":"invented","transitions":[],"fallback":{"kind":"complete"}}]
                """))
            using (var malformed = await SendAsync(host.Client, HttpMethod.Put, draftRoute,
                save with { Branch = new(malformedRule.RootElement) }))
                Assert.Equal(HttpStatusCode.BadRequest, malformed.StatusCode);

            var saved = await WriteAsync(host.Client, HttpMethod.Put, draftRoute, save);
            var reviewedRevision = saved.GetProperty("revision").GetInt64();
            Assert.Equal(oldRevision + 1, reviewedRevision);
            var loaded = await GetAsync(host.Client, draftRoute);
            Assert.Equal("first", Assert.Single(loaded.GetProperty("branch").GetProperty("rules").EnumerateArray())
                .GetProperty("fieldKey").GetString());
            var preserved = await WriteAsync(host.Client, HttpMethod.Put, draftRoute, new AqReplaceQuestionDraftRequest(reviewedRevision, fields));
            Assert.Equal(reviewedRevision, preserved.GetProperty("revision").GetInt64());
            Assert.True(preserved.TryGetProperty("branch", out _));
            using (var stale = await SendAsync(host.Client, HttpMethod.Put, draftRoute, save with { Branch = new(null) }))
                Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);
            using (var invalid = await SendAsync(host.Client, HttpMethod.Patch, draftRoute + "/questions",
                new AqUpdateDraftQuestionRequest(oldRevision, fields[0] with { Type = "text" })))
                Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);

            var savedPreview = new AqBranchPreviewRequest(reviewedRevision, default, Answers: [Answer("first", false)]);
            var simulated = await WriteAsync(host.Client, HttpMethod.Post, draftRoute + "/branch-preview", new
            {
                expectedDraftRevision = reviewedRevision,
                answers = savedPreview.Answers
            });
            Assert.Equal(["first"], simulated.GetProperty("reachedFields").EnumerateArray().Select(field => field.GetString()));
            var simulatedWithExplicitNullVersion = await WriteAsync(host.Client, HttpMethod.Post, draftRoute + "/branch-preview", new
            {
                expectedDraftRevision = reviewedRevision.ToString(System.Globalization.CultureInfo.InvariantCulture),
                answers = savedPreview.Answers,
                expectedCommonVersionId = (Guid?)null
            });
            Assert.Equal(["first"], simulatedWithExplicitNullVersion.GetProperty("reachedFields").EnumerateArray().Select(field => field.GetString()));
            using (var stale = await SendAsync(host.Client, HttpMethod.Post, draftRoute + "/branch-preview",
                savedPreview with { ExpectedDraftRevision = oldRevision }))
                Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);

            var blankCaption = await WriteAsync(host.Client, HttpMethod.Patch, draftRoute + "/questions",
                new AqUpdateDraftQuestionRequest(oldRevision, fields[0] with { Label = "" }));
            Assert.True(blankCaption.TryGetProperty("branch", out _));
            var blankCaptionRevision = blankCaption.GetProperty("revision").GetInt64();
            var explicitRuleSave = await WriteAsync(host.Client, HttpMethod.Put, draftRoute, save with
            {
                ExpectedVersionNo = blankCaptionRevision,
                Fields = [fields[0] with { Label = "" }, fields[1]]
            });
            Assert.Equal(blankCaptionRevision, explicitRuleSave.GetProperty("revision").GetInt64());
            Assert.Equal("", explicitRuleSave.GetProperty("questions")[0].GetProperty("field").GetProperty("label").GetString());
            Assert.True(explicitRuleSave.TryGetProperty("branch", out _));
            using (var unready = await SendAsync(host.Client, HttpMethod.Post, draftRoute + "/branch-preview",
                savedPreview with { ExpectedDraftRevision = blankCaptionRevision }))
                Assert.Equal(HttpStatusCode.BadRequest, unready.StatusCode);

            var mixedEdit = await WriteAsync(host.Client, HttpMethod.Patch, draftRoute + "/questions",
                new AqUpdateDraftQuestionRequest(oldRevision, fields[1] with { Required = false }));
            Assert.True(mixedEdit.TryGetProperty("branch", out _));
            await WriteAsync(host.Client, HttpMethod.Patch, draftRoute + "/questions",
                new AqUpdateDraftQuestionRequest(mixedEdit.GetProperty("revision").GetInt64(), fields[1]));
            var validCaption = await WriteAsync(host.Client, HttpMethod.Patch, draftRoute + "/questions",
                new AqUpdateDraftQuestionRequest(blankCaption.GetProperty("revision").GetInt64(), fields[0]));
            reviewedRevision = validCaption.GetProperty("revision").GetInt64();

            var publish = new AqPublishQuestionVersionRequest(versionBefore, "publish", null, null, null, reviewedRevision);
            using (var guarded = await SendAsync(host.Client, HttpMethod.Post, versions, publish))
            {
                Assert.Equal(HttpStatusCode.Conflict, guarded.StatusCode);
                Assert.Contains("Clear the saved branch rules", await guarded.Content.ReadAsStringAsync());
            }
            using (var legacy = await SendAsync(host.Client, HttpMethod.Post, versions,
                publish with { ExpectedDraftRevision = null, Fields = fields }))
                Assert.Equal(HttpStatusCode.Conflict, legacy.StatusCode);
            using (var restored = await SendAsync(host.Client, HttpMethod.Put, draftRoute,
                new AqReplaceQuestionDraftRequest(0, null, RestoreFromVersionId: priorId)))
                Assert.Equal(HttpStatusCode.Conflict, restored.StatusCode);

            var cleared = await WriteAsync(host.Client, HttpMethod.Put, draftRoute, save with
            {
                ExpectedVersionNo = reviewedRevision, Branch = new(null)
            });
            Assert.False(cleared.TryGetProperty("branch", out _));
            var clearedRevision = cleared.GetProperty("revision").GetInt64();
            Assert.Equal(reviewedRevision + 1, clearedRevision);
            using (var absent = await SendAsync(host.Client, HttpMethod.Post, draftRoute + "/branch-preview",
                savedPreview with { ExpectedDraftRevision = clearedRevision }))
                Assert.Equal(HttpStatusCode.BadRequest, absent.StatusCode);
            await WriteAsync(host.Client, HttpMethod.Post, versions, publish with { ExpectedDraftRevision = clearedRevision },
                HttpStatusCode.Created);
            var historical = await GetAsync(host.Client, $"{versions}/{priorId:D}");
            Assert.Equal(["first", "details"], historical.GetProperty("fields").EnumerateArray()
                .Select(field => field.GetProperty("fieldKey").GetString()));
            var currentDraft = await GetAsync(host.Client, draftRoute);
            var draftToArchive = await WriteAsync(host.Client, HttpMethod.Put, draftRoute,
                save with { ExpectedVersionNo = currentDraft.GetProperty("revision").GetInt64() });
            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var beforeArchive = await db.Set<SurveyQuestionDraft>().AsNoTracking().SingleAsync(draft =>
                draft.FormDefinitionId == formId && draft.ArchivedAtUtc == null);
            using (var envelope = JsonDocument.Parse(beforeArchive.QuestionsJson))
            {
                Assert.Equal(1, envelope.RootElement.GetProperty("BranchDraftVersion").GetInt32());
                Assert.Equal(JsonValueKind.Object, envelope.RootElement.GetProperty("Questions").ValueKind);
            }
            await WriteAsync(host.Client, HttpMethod.Put, draftRoute,
                new AqReplaceQuestionDraftRequest(draftToArchive.GetProperty("revision").GetInt64(), null, Archive: true));
            Assert.False((await GetAsync(host.Client, draftRoute)).TryGetProperty("branch", out _));
            var archived = await db.Set<SurveyQuestionDraft>().SingleAsync(draft =>
                draft.FormDefinitionId == formId && draft.ArchivedAtUtc != null);
            Assert.Equal(beforeArchive.QuestionsJson, archived.QuestionsJson);
            Assert.Equal("first", Assert.Single(archived.ReadBranchRules()!.Value.EnumerateArray()).GetProperty("fieldKey").GetString());

            // Legacy numeric JSON retains its exact value on draft load and after a browser round trip.
            var numericFields = new[] { fields[0] with { Type = "number" }, fields[1] };
            using var numericRule = JsonDocument.Parse("""
                [{"fieldKey":"first","transitions":[
                  {"condition":{"kind":"comparison","fieldKey":"first","comparison":"atLeast","operand":9007199254740993.000000001},
                   "destination":{"kind":"complete"}}
                ]}]
                """);
            await WriteAsync(host.Client, HttpMethod.Put, draftRoute,
                new AqReplaceQuestionDraftRequest(0, numericFields, Branch: new(numericRule.RootElement)));
            var numericRead = await GetAsync(host.Client, draftRoute);
            var browserRules = numericRead.GetProperty("branch").GetProperty("rules");
            Assert.Equal("9007199254740993.000000001", browserRules[0].GetProperty("transitions")[0]
                .GetProperty("condition").GetProperty("operand").GetProperty("decimal").GetString());
            var numericRevision = numericRead.GetProperty("revision").GetInt64();
            var resaved = await WriteAsync(host.Client, HttpMethod.Put, draftRoute,
                new AqReplaceQuestionDraftRequest(numericRevision, numericFields, Branch: new(browserRules)));
            Assert.Equal(numericRevision, resaved.GetProperty("revision").GetInt64());

            var atThreshold = await WriteAsync(host.Client, HttpMethod.Post, draftRoute + "/branch-preview",
                new AqBranchPreviewRequest(numericRevision, default, [Answer("first", 9007199254740993.000000001m)]));
            Assert.Equal(["first"], atThreshold.GetProperty("reachedFields").EnumerateArray().Select(field => field.GetString()));
            var belowThreshold = await WriteAsync(host.Client, HttpMethod.Post, draftRoute + "/branch-preview",
                new AqBranchPreviewRequest(numericRevision, default, [Answer("first", 9007199254740993m)]));
            Assert.Equal(["first", "details"],
                belowThreshold.GetProperty("reachedFields").EnumerateArray().Select(field => field.GetString()));

            Assert.Empty(await db.Set<FormSubmission>().ToListAsync());
            Assert.Empty(await db.Set<PublishedSurveySchema>().Where(schema => schema.BranchSnapshotJson != null).ToListAsync());
        }, enableDraftArchival: true);

    [PostgreSqlFact]
    public Task ScopedTemplatesPublishImmutableVersionsAndInstantiateIndependentDrafts() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, _) =>
        {
            const string forms = "/api/v1/core/forms";
            const string templates = "/api/v1/core/survey-templates";
            await host.LoginAsync();
            await GrantOperatorAsync(database, host, project);
            var destination = new AqFormOwnerRequest("project", project.Id);
            var form = await WriteAsync(host.Client, HttpMethod.Post, forms,
                new AqCreateFormRequest(destination, "survey", "Template source", null), HttpStatusCode.Created);
            var formId = form.GetProperty("id").GetGuid();
            var section = new SurveySection("first-section", "Template section");
            var field = new AqFormField("first", "Original", "singleChoice", true, [new("one", "One")], new(Section: section));
            var initial = await WriteAsync(host.Client, HttpMethod.Post, $"{forms}/{formId:D}/versions",
                new AqPublishQuestionVersionRequest(1, "publish", [field], null, null), HttpStatusCode.Created);
            var source = new AqFormCopySource(formId, initial.GetProperty("id").GetGuid());
            var replacement = await WriteAsync(host.Client, HttpMethod.Post, $"{forms}/{formId:D}/versions",
                new AqPublishQuestionVersionRequest(2, "publish", [field with { Label = "Updated source" }], null, null), HttpStatusCode.Created);
            var updatedSource = new AqFormCopySource(formId, replacement.GetProperty("id").GetGuid());
            using var guest = AqPostgreSqlScenario.CreateGuestClient(host);
            guest.DefaultRequestHeaders.Add("X-Tenant-Slug", host.Tenant.Slug);
            using (var denied = await SendAsync(guest, HttpMethod.Post, templates,
                new AqTemplatePublishRequest(0, source, "Guest", new("personal", host.Actor.Id))))
                Assert.Equal(HttpStatusCode.Unauthorized, denied.StatusCode);
            using (var denied = await SendAsync(host.Client, HttpMethod.Post, templates,
                new AqTemplatePublishRequest(0, source, "Foreign", new("personal", host.ForeignRecipient.Id))))
                Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
            var tenantOwner = new AqFormOwnerRequest("tenant", host.Tenant.Id);
            using (var denied = await SendAsync(host.Client, HttpMethod.Post, templates,
                new AqTemplatePublishRequest(0, source, "Tenant", tenantOwner)))
                Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var member = await db.Set<TenantUser>().SingleAsync(row => row.TenantId == host.Tenant.Id && row.UserId == host.Actor.Id);
            member.Role = TenantUserRole.Admin;
            var workspaceMember = await db.WorkspaceMembers.SingleAsync(row => row.WorkspaceId == project.WorkspaceId && row.UserId == host.Actor.Id);
            workspaceMember.Role = WorkspaceRole.Admin;
            var foreignUser = await db.Users.SingleAsync(row => row.Id == host.ForeignRecipient.Id);
            foreignUser.PasswordHash = host.Actor.PasswordHash;
            var foreignSlug = await (from foreignMembership in db.Set<TenantUser>()
                                     join tenant in db.Tenants on foreignMembership.TenantId equals tenant.Id
                                     where foreignMembership.UserId == foreignUser.Id
                                     select tenant.Slug).SingleAsync();
            await db.SaveChangesAsync();
            using var foreign = AqPostgreSqlScenario.CreateGuestClient(host);
            foreign.DefaultRequestHeaders.Add("X-Tenant-Slug", foreignSlug);
            using (var login = await AdmissionHost.PostAsync(foreign, "/api/auth/login",
                new LoginRequest(foreignUser.Email, AdmissionHost.Password)))
                Assert.Equal(HttpStatusCode.OK, login.StatusCode);

            var templateAccessRoute = $"/api/v1/core/forms/workspace-access?workspaceId={project.WorkspaceId:D}&templateManagement=true";
            var templateAccess = await GetAsync(host.Client, templateAccessRoute);
            Assert.True(templateAccess.GetProperty("canManageWorkspaceTemplates").GetBoolean());
            Assert.True(templateAccess.GetProperty("canManageTenantTemplates").GetBoolean());

            foreach (var owner in new[] { new AqFormOwnerRequest("personal", host.Actor.Id),
                new AqFormOwnerRequest("workspace", project.WorkspaceId), tenantOwner })
            {
                var created = await WriteAsync(host.Client, HttpMethod.Post, templates,
                    new AqTemplatePublishRequest(0, source, "First version", owner), HttpStatusCode.Created);
                var templateId = created.GetProperty("id").GetGuid();
                var firstVersion = created.GetProperty("versionId").GetGuid();
                var route = $"{templates}/{templateId:D}";
                var listing = $"{templates}?scopeType={owner.ScopeType}&scopeId={owner.ScopeId:D}";
                Assert.Equal(templateId, Assert.Single((await GetAsync(host.Client, listing)).GetProperty("items").EnumerateArray())
                    .GetProperty("id").GetGuid());
                using (var denied = await foreign.GetAsync(route + "/versions"))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);

                var update = new AqTemplatePublishRequest(1, updatedSource, "Second version");
                var competitors = await Task.WhenAll(
                    SendAsync(host.Client, HttpMethod.Post, route + "/versions", update),
                    SendAsync(host.Client, HttpMethod.Post, route + "/versions", update with { Title = "Competing version" }));
                using var firstResult = competitors[0];
                using var secondResult = competitors[1];
                Assert.Single(competitors, response => response.StatusCode == HttpStatusCode.Created);
                Assert.Single(competitors, response => response.StatusCode == HttpStatusCode.Conflict);
                using var current = JsonDocument.Parse(await competitors.Single(response => response.IsSuccessStatusCode).Content.ReadAsStringAsync());
                Assert.NotEqual(firstVersion, current.RootElement.GetProperty("data").GetProperty("versionId").GetGuid());
                Assert.Equal(2, (await GetAsync(host.Client, route + "/versions")).GetProperty("items").GetArrayLength());


                var previewPath = route + $"/versions/{firstVersion:D}";
                var preview = await GetAsync(host.Client, previewPath);
                var previewQuestion = Assert.Single(preview.GetProperty("fields").EnumerateArray());
                Assert.Equal("First version", preview.GetProperty("title").GetString());
                Assert.Equal("Original", previewQuestion.GetProperty("label").GetString());
                Assert.Equal("One", Assert.Single(previewQuestion.GetProperty("options").EnumerateArray()).GetProperty("label").GetString());
                using (var denied = await foreign.GetAsync(previewPath))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);

                var use = new AqTemplateUseRequest(templateId, firstVersion, Guid.NewGuid());
                var request = new AqCreateFormRequest(destination, "survey", "Independent copy", null, Template: use);
                using (var stale = await SendAsync(host.Client, HttpMethod.Post, forms,
                    request with { Template = use with { TemplateVersionId = Guid.NewGuid() } }))
                    Assert.Equal(HttpStatusCode.NotFound, stale.StatusCode);
                var copy = await WriteAsync(host.Client, HttpMethod.Post, forms, request, HttpStatusCode.Created);
                var copyId = copy.GetProperty("id").GetGuid();
                var replay = await WriteAsync(host.Client, HttpMethod.Post, forms, request, HttpStatusCode.Created);
                Assert.Equal(copyId, replay.GetProperty("id").GetGuid());
                using (var changed = await SendAsync(host.Client, HttpMethod.Post, forms, request with { Title = "Changed intent" }))
                    Assert.Equal(HttpStatusCode.Conflict, changed.StatusCode);
                var draft = await db.Set<SurveyQuestionDraft>().AsNoTracking().SingleAsync(row => row.FormDefinitionId == copyId);
                var independent = Assert.Single(draft.ReadQuestions()).Field;
                Assert.Equal("Original", independent.Label);
                Assert.NotEqual(field.FieldKey, independent.FieldKey);
                Assert.NotEqual(section.SectionKey, independent.Constraints?.Section?.SectionKey);
                Assert.NotEqual("one", Assert.Single(independent.Options).OptionKey);
                var provenance = await db.Set<SurveyTemplateInstantiation>().AsNoTracking().SingleAsync(row => row.FormId == copyId);
                Assert.Equal(firstVersion, provenance.TemplateVersionId);

                if (owner == tenantOwner)
                {
                    member.Role = TenantUserRole.Member;
                    await db.SaveChangesAsync();
                    var downgraded = await GetAsync(host.Client, templateAccessRoute);
                    Assert.False(downgraded.TryGetProperty("canManageTenantTemplates", out JsonElement _));
                    using var denied = await SendAsync(host.Client, HttpMethod.Post, route + "/retire", new AqTemplateRetireRequest(2));
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                    member.Role = TenantUserRole.Admin;
                    await db.SaveChangesAsync();
                }
                await WriteAsync(host.Client, HttpMethod.Post, route + "/retire", new AqTemplateRetireRequest(2));
                Assert.Empty((await GetAsync(host.Client, listing)).GetProperty("items").EnumerateArray());
                using var retired = await SendAsync(host.Client, HttpMethod.Post, forms,
                    request with { Template = use with { IntentId = Guid.NewGuid() } });
                Assert.Equal(HttpStatusCode.NotFound, retired.StatusCode);
            }
            Assert.Empty(await db.Set<FormSubmission>().ToListAsync());
            Assert.Empty(await db.Set<SurveyPublicCode>().ToListAsync());
        });

    [PostgreSqlFact]
    public Task StandardTemplateCreatesIndependentProjectDraftsUnderExistingCreationAuthority() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, _) =>
        {
            const string forms = "/api/v1/core/forms";
            await host.LoginAsync();
            var request = new AqCreateFormRequest(new("project", project.Id), "survey", "Template draft", null,
                StandardTemplateVersion: "presentation-feedback-v1");
            using (var denied = await SendAsync(host.Client, HttpMethod.Post, forms, request))
                Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);

            await GrantOperatorAsync(database, host, project);
            using (var unknown = await SendAsync(host.Client, HttpMethod.Post, forms,
                       request with { StandardTemplateVersion = "presentation-feedback-v2" }))
                Assert.Equal(HttpStatusCode.BadRequest, unknown.StatusCode);
            using (var ambiguous = await SendAsync(host.Client, HttpMethod.Post, forms,
                       request with { CopyFrom = new(Guid.NewGuid(), Guid.NewGuid()) }))
                Assert.Equal(HttpStatusCode.BadRequest, ambiguous.StatusCode);

            var first = await WriteAsync(host.Client, HttpMethod.Post, forms, request, HttpStatusCode.Created);
            var second = await WriteAsync(host.Client, HttpMethod.Post, forms, request with { Title = "Second draft" }, HttpStatusCode.Created);
            var firstId = first.GetProperty("id").GetGuid();
            var secondId = second.GetProperty("id").GetGuid();
            Assert.NotEqual(firstId, secondId);
            Assert.Equal("draft", first.GetProperty("state").GetString());
            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var drafts = await db.Set<SurveyQuestionDraft>().AsNoTracking().Where(draft =>
                draft.FormDefinitionId == firstId || draft.FormDefinitionId == secondId).ToArrayAsync();
            Assert.Equal(2, drafts.Length);
            var firstFields = drafts.Single(draft => draft.FormDefinitionId == firstId).ReadQuestions();
            var secondFields = drafts.Single(draft => draft.FormDefinitionId == secondId).ReadQuestions();
            Assert.Equal(2, firstFields.Count);
            Assert.Equal("What stood out from the presentation?", firstFields[0].Field.Constraints?.LabelTranslations?.En);
            Assert.Empty(firstFields.Select(question => question.Field.FieldKey)
                .Intersect(secondFields.Select(question => question.Field.FieldKey), StringComparer.Ordinal));
            Assert.False(await db.Set<FormVersion>().AnyAsync(row => row.FormDefinitionId == firstId || row.FormDefinitionId == secondId));
        });

    [PostgreSqlFact]
    public Task CopiesAnAuthorizedCommonVersionIntoAnIndependentDraft() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, _) =>
        {
            const string forms = "/api/v1/core/forms";
            await host.LoginAsync();
            await GrantOperatorAsync(database, host, project);
            var owner = new AqFormOwnerRequest("project", project.Id);
            var source = await WriteAsync(host.Client, HttpMethod.Post, forms,
                new AqCreateFormRequest(owner, "survey", "Source survey", "Synthetic description"), HttpStatusCode.Created);
            var sourceId = source.GetProperty("id").GetGuid();
            var sourcePath = $"{forms}/{sourceId:D}";
            var published = await WriteAsync(host.Client, HttpMethod.Post, sourcePath + "/versions", new
            {
                expectedVersionNo = 1,
                action = "publish",
                fields = new[] { new
                {
                    fieldKey = "source-question", label = "Synthetic choice", type = "singleChoice", required = true,
                    options = new[] { new { optionKey = "source-option", label = "Synthetic option" } },
                    constraints = new { labelTranslations = new { en = "Translated synthetic choice" } }
                } }
            }, HttpStatusCode.Created);
            var versionId = published.GetProperty("id").GetGuid();
            var request = new AqCreateFormRequest(owner, "survey", "Copied survey", null, new(sourceId, versionId));
            using (var unknownDestination = await SendAsync(host.Client, HttpMethod.Post, forms,
                request with { Owner = new AqFormOwnerRequest("project", Guid.NewGuid()) }))
                Assert.Equal(HttpStatusCode.NotFound, unknownDestination.StatusCode);
            using (var unknownVersion = await SendAsync(host.Client, HttpMethod.Post, forms,
                request with { CopyFrom = new(sourceId, Guid.NewGuid()) }))
                Assert.Equal(HttpStatusCode.NotFound, unknownVersion.StatusCode);

            var copied = await WriteAsync(host.Client, HttpMethod.Post, forms, request, HttpStatusCode.Created);
            var copyId = copied.GetProperty("id").GetGuid();
            Assert.NotEqual(sourceId, copyId);
            Assert.Equal("draft", copied.GetProperty("state").GetString());
            Assert.Equal(1, copied.GetProperty("versionNo").GetInt64());
            var copyPath = $"{forms}/{copyId:D}";
            var draft = await GetAsync(host.Client, copyPath + "/question-draft");
            Assert.Equal(1, draft.GetProperty("revision").GetInt64());
            var field = Assert.Single(draft.GetProperty("questions").EnumerateArray()).GetProperty("field");
            Assert.NotEqual("source-question", field.GetProperty("fieldKey").GetString());
            Assert.Equal("Synthetic choice", field.GetProperty("label").GetString());
            Assert.True(field.GetProperty("required").GetBoolean());
            Assert.Equal("Translated synthetic choice", field.GetProperty("constraints").GetProperty("labelTranslations").GetProperty("en").GetString());
            var option = Assert.Single(field.GetProperty("options").EnumerateArray());
            Assert.NotEqual("source-option", option.GetProperty("optionKey").GetString());
            Assert.Equal("Synthetic option", option.GetProperty("label").GetString());
            Assert.Empty((await GetAsync(host.Client, copyPath + "/versions")).GetProperty("items").EnumerateArray());
            var original = await GetAsync(host.Client, $"{sourcePath}/versions/{versionId:D}");
            Assert.Equal("source-question", Assert.Single(original.GetProperty("fields").EnumerateArray()).GetProperty("fieldKey").GetString());

            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var duplicate = await db.Set<FormDefinition>().SingleAsync(row => row.Id == copyId);
            Assert.Equal(project.Id, duplicate.ProjectId);
            Assert.Equal("Copied survey", duplicate.Title);
            Assert.Equal("Synthetic description", duplicate.Description);
            Assert.False(await db.Set<SurveyCampaign>().AnyAsync(row => row.FormDefinitionId == copyId));
            Assert.False(await db.Set<FormSubmission>().AnyAsync(row => row.FormDefinitionId == copyId));
        });

    [PostgreSqlFact]
    public Task RejectedRetentionChangesDoNotApplyOtherCampaignSettings() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            const string forms = "/api/v1/core/forms";
            await host.LoginAsync();
            await GrantOperatorAsync(database, host, project);
            var eventRoute = $"/api/v1/core/events/{activity.Id:D}";
            await WriteAsync(host.Client, HttpMethod.Patch, eventRoute + "/feedback-settings", new
            {
                expectedVersionNo = 1, startAt = activity.StartsAt, endAt = activity.EndsAt, timeZone = "UTC"
            });
            var form = await WriteAsync(host.Client, HttpMethod.Post, forms,
                new AqCreateFormRequest(new("project", project.Id), "survey", "Synthetic retention guard", null),
                HttpStatusCode.Created);
            var campaign = await WriteAsync(host.Client, HttpMethod.Post, eventRoute + "/survey-campaigns",
                new AqCreateCampaignRequest(form.GetProperty("id").GetGuid(), null), HttpStatusCode.Created);
            var campaignId = campaign.GetProperty("id").GetGuid();
            var route = $"/api/v1/core/survey-campaigns/{campaignId:D}";
            var revision = campaign.GetProperty("versionNo").GetInt64();
            var mixed = new AqUpdateCampaignRequest(revision, Enabled: true, Published: true,
                Retention: new(Guid.NewGuid(), "Synthetic unapproved policy"), ResponseCapacity: new(2));

            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var grant = await db.Set<CapabilityGrant>().SingleAsync(row => row.TenantId == project.TenantId &&
                row.ScopeId == project.WorkspaceId && row.SubjectUserId == host.Actor.Id &&
                row.CapabilityKey == "survey.retention.manage");
            var initialAudit = await db.AuditLogs.AsNoTracking().SingleAsync(row =>
                row.TenantId == project.TenantId && row.EntityId == campaignId && row.Action == "aq.campaign.create");

            grant.RevokedAt = DateTimeOffset.UtcNow;
            await db.SaveChangesAsync();
            using (var forbidden = await SendAsync(host.Client, HttpMethod.Patch, route, mixed))
            {
                Assert.Equal(HttpStatusCode.Forbidden, forbidden.StatusCode);
                using var error = JsonDocument.Parse(await forbidden.Content.ReadAsStringAsync());
                Assert.Equal("CapabilityDenied", error.RootElement.GetProperty("error").GetProperty("code").GetString());
            }
            await AssertCampaignUnchangedAsync(db, project.TenantId, campaignId, revision, initialAudit.Id);

            grant.RevokedAt = null;
            await db.SaveChangesAsync();
            using (var unapproved = await SendAsync(host.Client, HttpMethod.Patch, route, mixed))
            {
                Assert.Equal(HttpStatusCode.Conflict, unapproved.StatusCode);
                using var error = JsonDocument.Parse(await unapproved.Content.ReadAsStringAsync());
                Assert.Equal("InvalidStateTransition", error.RootElement.GetProperty("error").GetProperty("code").GetString());
            }
            await AssertCampaignUnchangedAsync(db, project.TenantId, campaignId, revision, initialAudit.Id);

            var updated = await WriteAsync(host.Client, HttpMethod.Patch, route, mixed with { Retention = null });
            Assert.Equal(revision + 1, updated.GetProperty("versionNo").GetInt64());
            Assert.True(updated.GetProperty("enabled").GetBoolean());
            Assert.True(updated.GetProperty("published").GetBoolean());
            Assert.Equal(2L, updated.GetProperty("responseCapacity").GetProperty("limit").GetInt64());
            Assert.Single(await db.AuditLogs.AsNoTracking().Where(row => row.TenantId == project.TenantId &&
                row.EntityId == campaignId && row.Action == "aq.campaign.settings.update").ToListAsync());

            static async Task AssertCampaignUnchangedAsync(
                AppDbContext db, Guid tenantId, Guid campaignId, long revision, Guid initialAuditId)
            {
                var stored = await db.Set<SurveyCampaign>().AsNoTracking().SingleAsync(row =>
                    row.TenantId == tenantId && row.Id == campaignId);
                Assert.Equal(revision, stored.VersionNo);
                Assert.False(stored.IsEnabled);
                Assert.False(stored.IsPublished);
                Assert.Null(stored.RetentionPolicyId);
                Assert.Null(stored.ResponseLimit);
                Assert.Equal(0L, stored.AcceptedResponseCount);
                var auditIds = await db.AuditLogs.AsNoTracking().Where(row =>
                    row.TenantId == tenantId && row.EntityId == campaignId).Select(row => row.Id).ToListAsync();
                Assert.Equal(initialAuditId, Assert.Single(auditIds));
            }
        });

    [PostgreSqlFact]
    public Task OperatorBuildsSurveyAndRotatesTheSameTargetThroughHostedRoutes() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            const string core = "/api/v1/core";
            var eventRoute = $"{core}/events/{activity.Id:D}";
            await host.LoginAsync();
            using (var denied = await host.Client.GetAsync(eventRoute + "/presentations"))
                Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
            using (var denied = await host.Client.GetAsync(eventRoute + "/program-readiness"))
                Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);

            await GrantOperatorAsync(database, host, project);
            var missingSettings = await GetAsync(host.Client, eventRoute + "/program-readiness");
            Assert.False(missingSettings.GetProperty("ready").GetBoolean());
            Assert.Contains(missingSettings.GetProperty("issues").EnumerateArray(), issue =>
                issue.GetProperty("code").GetString() == "ReceptionConfigurationMissing" && issue.GetProperty("blocking").GetBoolean());

            var settings = await WriteAsync(host.Client, HttpMethod.Patch, eventRoute + "/feedback-settings", new
            {
                expectedVersionNo = 1L,
                startAt = activity.StartsAt,
                endAt = activity.EndsAt,
                timeZone = "UTC",
                nameMode = "anonymous"
            });
            Assert.Equal(2, settings.GetProperty("versionNo").GetInt64());
            using (var denied = await SendAsync(host.Client, HttpMethod.Patch, eventRoute + "/feedback-settings", new
            {
                expectedVersionNo = settings.GetProperty("versionNo").GetInt64(), programPublished = true,
            }))
                Assert.Equal(HttpStatusCode.Conflict, denied.StatusCode);

            var primary = await CreatePresentationAsync(host.Client, eventRoute, activity, "合成発表");
            var alternate = await CreatePresentationAsync(host.Client, eventRoute, activity, "Synthetic alternate");
            var presentationId = primary.GetProperty("presentation").GetProperty("id").GetGuid();
            var alternateId = alternate.GetProperty("presentation").GetProperty("id").GetGuid();
            var firstPage = await GetAsync(host.Client, eventRoute + "/presentations?pageSize=1");
            var cursor = firstPage.GetProperty("nextCursor").GetString();
            Assert.False(string.IsNullOrWhiteSpace(cursor));
            var secondPage = await GetAsync(host.Client, eventRoute + "/presentations?pageSize=1&cursor=" + Uri.EscapeDataString(cursor));
            var ids = new[] { firstPage, secondPage }.Select(page =>
                Assert.Single(page.GetProperty("items").EnumerateArray()).GetProperty("presentation").GetProperty("id").GetGuid()).ToArray();
            Assert.Equal(new[] { presentationId, alternateId }.Order(), ids.Order());

            var assignmentsRoute = $"{core}/presentations/{presentationId:D}/participants";
            var assignmentRequest = new
            {
                expectedVersionNo = primary.GetProperty("versionNo").GetInt64(),
                assignments = new[] { new { role = "presenter", personRef = host.Actor.Id } },
                pendingPresenters = new[] { new { pendingRosterRef = "synthetic-pending" } }
            };
            var assignment = await WriteAsync(host.Client, HttpMethod.Put, assignmentsRoute, assignmentRequest);
            Assert.Equal(host.Actor.Id, Assert.Single(assignment.GetProperty("assignments").EnumerateArray()).GetProperty("personRef").GetGuid());
            Assert.Equal("synthetic-pending", Assert.Single(assignment.GetProperty("pendingPresenters").EnumerateArray())
                .GetProperty("pendingRosterRef").GetString());
            var assignmentRead = await GetAsync(host.Client, assignmentsRoute);
            Assert.Equal(assignment.GetProperty("versionNo").GetInt64(), assignmentRead.GetProperty("versionNo").GetInt64());
            using (var stale = await SendAsync(host.Client, HttpMethod.Put, assignmentsRoute, assignmentRequest))
                Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);

            var form = await WriteAsync(host.Client, HttpMethod.Post, core + "/forms", new
            {
                owner = new AqFormOwnerRequest("project", project.Id),
                purpose = "survey",
                title = "Synthetic AQ form",
                description = "Protected form catalogue detail"
            }, HttpStatusCode.Created);
            var formId = form.GetProperty("id").GetGuid();
            var common = await WriteAsync(host.Client, HttpMethod.Post, $"{core}/forms/{formId:D}/versions", new
            {
                expectedVersionNo = form.GetProperty("versionNo").GetInt64(),
                action = "publish",
                fields = new[] { new { fieldKey = "rating", label = "Rating", type = "number", required = true } }
            }, HttpStatusCode.Created);

            var campaign = await WriteAsync(host.Client, HttpMethod.Post, eventRoute + "/survey-campaigns", new
            {
                formDefinitionId = formId,
                policyRef = activity.Id
            }, HttpStatusCode.Created);
            var campaignId = campaign.GetProperty("id").GetGuid();
            var campaignRoute = $"{core}/survey-campaigns/{campaignId:D}";
            using (var deniedRetention = await SendAsync(host.Client, HttpMethod.Patch, campaignRoute,
                new AqUpdateCampaignRequest(campaign.GetProperty("versionNo").GetInt64(), Enabled: null,
                    Published: null, Retention: new AqRetentionPolicyRequest(Guid.NewGuid(), "Synthetic unapproved policy"))))
            {
                Assert.Equal(HttpStatusCode.Conflict, deniedRetention.StatusCode);
            }
            const string publishedDescription = "**公開のお知らせ**\n- [Details](https://example.test)";
            using (var oversized = await SendAsync(host.Client, HttpMethod.Post, campaignRoute + "/targets", new
            {
                presentationId,
                commonVersionId = common.GetProperty("id").GetGuid(),
                settings = new { enabled = true, resultsStopped = false },
                publicDescriptionMarkdown = new string('表', 4_000)
            }))
                Assert.Equal(HttpStatusCode.BadRequest, oversized.StatusCode);

            using (var invalidTheme = await SendAsync(host.Client, HttpMethod.Post, campaignRoute + "/targets", new
            {
                presentationId,
                commonVersionId = common.GetProperty("id").GetGuid(),
                settings = new { enabled = true, resultsStopped = false },
                publicThemePreset = "custom"
            }))
                Assert.Equal(HttpStatusCode.BadRequest, invalidTheme.StatusCode);

            var target = await WriteAsync(host.Client, HttpMethod.Post, campaignRoute + "/targets", new
            {
                presentationId,
                commonVersionId = common.GetProperty("id").GetGuid(),
                settings = new { enabled = true, resultsStopped = false },
                publicThemePreset = "school",
                publicDescriptionMarkdown = publishedDescription.Replace("\n", "\r\n", StringComparison.Ordinal)
            }, HttpStatusCode.Created);
            var targetId = target.GetProperty("id").GetGuid();
            var code = target.GetProperty("surveyEntryRef").GetString();
            await AssertProtectedDesignCandidateAsync(database, host, project, targetId, formId);

            // A presentation can have one target in each of several campaigns.
            var otherCampaign = await WriteAsync(host.Client, HttpMethod.Post, eventRoute + "/survey-campaigns", new
            {
                formDefinitionId = formId,
                policyRef = activity.Id
            }, HttpStatusCode.Created);
            var otherCampaignRoute = $"{core}/survey-campaigns/{otherCampaign.GetProperty("id").GetGuid():D}";
            await WriteAsync(host.Client, HttpMethod.Patch, otherCampaignRoute, new
            {
                expectedVersionNo = otherCampaign.GetProperty("versionNo").GetInt64(),
                enabled = true,
                published = true
            });
            var otherTarget = await WriteAsync(host.Client, HttpMethod.Post, otherCampaignRoute + "/targets", new
            {
                presentationId,
                commonVersionId = common.GetProperty("id").GetGuid(),
                settings = new { enabled = true, resultsStopped = false }
            }, HttpStatusCode.Created);
            var otherTargetId = otherTarget.GetProperty("id").GetGuid();
            var otherCode = otherTarget.GetProperty("surveyEntryRef").GetString();
            Assert.NotEqual(targetId, otherTargetId);
            Assert.NotEqual(code, otherCode);

            var draft = await WriteAsync(host.Client, HttpMethod.Patch, eventRoute + "/feedback-settings", new
            {
                expectedVersionNo = settings.GetProperty("versionNo").GetInt64(),
                startAt = activity.StartsAt.ToOffset(TimeSpan.FromHours(9)),
                endAt = activity.EndsAt.ToOffset(TimeSpan.FromHours(9)),
                timeZone = "Asia/Tokyo",
                publicFields = new[] { "presenterNames" },
                programTargets = new[] { new { presentationId, targetId } }
            });
            Assert.Equal(activity.StartsAt.ToUniversalTime(), draft.GetProperty("settings").GetProperty("startAt").GetDateTimeOffset());
            var blocked = await GetAsync(host.Client, eventRoute + "/program-readiness");
            Assert.False(blocked.GetProperty("ready").GetBoolean());
            var blockingIssues = blocked.GetProperty("issues").EnumerateArray().Where(issue => issue.GetProperty("blocking").GetBoolean())
                .Select(issue => issue.GetProperty("code").GetString()).ToArray();
            Assert.Contains("PresenterNamesApprovalRequired", blockingIssues);
            Assert.Contains("ProgramCampaignUnpublished", blockingIssues);
            Assert.NotNull(code);
            Assert.DoesNotContain(code, blocked.GetRawText(), StringComparison.Ordinal);

            using (var denied = await SendAsync(host.Client, HttpMethod.Patch, eventRoute + "/feedback-settings", new
            {
                expectedVersionNo = draft.GetProperty("versionNo").GetInt64(), programPublished = true, publicFields = new[] { "title" }
            }))
                Assert.Equal(HttpStatusCode.Conflict, denied.StatusCode);
            var scoped = await WriteAsync(host.Client, HttpMethod.Patch, eventRoute + "/feedback-settings", new
            {
                expectedVersionNo = draft.GetProperty("versionNo").GetInt64(), publicFields = new[] { "title" }
            });
            var publishedCampaign = await WriteAsync(host.Client, HttpMethod.Patch, campaignRoute, new
            {
                expectedVersionNo = campaign.GetProperty("versionNo").GetInt64(),
                enabled = true,
                published = true,
                responseCapacity = new { limit = 2L }
            });
            Assert.Equal(2L, publishedCampaign.GetProperty("responseCapacity").GetProperty("limit").GetInt64());
            using (var ambiguous = await SendAsync(host.Client, HttpMethod.Patch, eventRoute + "/feedback-settings", new
            {
                expectedVersionNo = scoped.GetProperty("versionNo").GetInt64(),
                programPublished = true,
                publicFields = new[] { "title" },
                programTargets = new[] { new { presentationId, targetId }, new { presentationId, targetId = otherTargetId } }
            }))
            {
                Assert.Equal(HttpStatusCode.BadRequest, ambiguous.StatusCode);
            }

            var ready = await GetAsync(host.Client, eventRoute + "/program-readiness");
            Assert.True(ready.GetProperty("ready").GetBoolean());
            Assert.Equal(scoped.GetProperty("versionNo").GetInt64(), ready.GetProperty("expectedVersionNo").GetInt64());
            Assert.Contains(ready.GetProperty("issues").EnumerateArray(), issue =>
                issue.GetProperty("code").GetString() == "ProgramReviewerAssignmentMissing" && !issue.GetProperty("blocking").GetBoolean());
            using (var denied = await SendAsync(host.Client, HttpMethod.Patch, eventRoute + "/feedback-settings", new
            {
                expectedVersionNo = ready.GetProperty("expectedVersionNo").GetInt64(), programPublished = true,
                startAt = activity.EndsAt, endAt = activity.StartsAt,
            }))
                Assert.Equal(HttpStatusCode.Conflict, denied.StatusCode);
            var configuredProgram = await WriteAsync(host.Client, HttpMethod.Patch, eventRoute + "/feedback-settings", new
            {
                expectedVersionNo = ready.GetProperty("expectedVersionNo").GetInt64(), programPublished = true
            });
            using (var invalidOffset = await SendAsync(host.Client, HttpMethod.Patch, eventRoute + "/feedback-settings", new
            {
                expectedVersionNo = configuredProgram.GetProperty("versionNo").GetInt64(),
                startAt = activity.StartsAt.ToOffset(TimeSpan.FromHours(8))
            }))
                Assert.Equal(HttpStatusCode.BadRequest, invalidOffset.StatusCode);
            var programSharePath = eventRoute + "/program-code/qr-share";
            using (var unissuedShare = await host.Client.GetAsync(programSharePath))
                Assert.Equal(HttpStatusCode.NotFound, unissuedShare.StatusCode);
            var programQrPath = eventRoute + "/program-code/qr-export";
            var programPdfPath = programQrPath + "?format=pdf";
            using (var unissuedQr = await host.Client.GetAsync(programQrPath))
                Assert.Equal(HttpStatusCode.NotFound, unissuedQr.StatusCode);
            using (var unissuedPdf = await host.Client.GetAsync(programPdfPath))
                Assert.Equal(HttpStatusCode.NotFound, unissuedPdf.StatusCode);
            var program = await WriteAsync(host.Client, HttpMethod.Post, eventRoute + "/program-code/rotate", new
            {
                expectedVersionNo = configuredProgram.GetProperty("versionNo").GetInt64()
            });
            var publicProgramPath = "/api/v1/public/events/" + program.GetProperty("entryRef").GetString() + "/presentations";
            using var guest = AqPostgreSqlScenario.CreateGuestClient(host);
            using (var guestProgramShare = await guest.GetAsync(programSharePath))
                Assert.Equal(HttpStatusCode.Unauthorized, guestProgramShare.StatusCode);
            using (var programShare = await host.Client.GetAsync(programSharePath))
            {
                Assert.Equal(HttpStatusCode.OK, programShare.StatusCode);
                Assert.True(programShare.Headers.CacheControl?.NoStore is true);
                using var document = JsonDocument.Parse(await programShare.Content.ReadAsStringAsync());
                var data = document.RootElement.GetProperty("data");
                var expectedUrl = new Uri(host.Client.BaseAddress!,
                    "/app/aq/events/" + program.GetProperty("entryRef").GetString()).AbsoluteUri;
                Assert.Equal(expectedUrl, data.GetProperty("programUrl").GetString());
                Assert.Equal(AqQrDocuments.Png(expectedUrl), Convert.FromBase64String(data.GetProperty("pngBase64").GetString()!));
            }
            using (var guestQr = await guest.GetAsync(programQrPath))
                Assert.Equal(HttpStatusCode.Unauthorized, guestQr.StatusCode);
            using (var programQr = await host.Client.GetAsync(programQrPath))
            {
                Assert.Equal(HttpStatusCode.OK, programQr.StatusCode);
                Assert.Equal("image/png", programQr.Content.Headers.ContentType?.MediaType);
                Assert.True(programQr.Headers.CacheControl?.NoStore is true);
                var programUrl = new Uri(host.Client.BaseAddress!, "/app/aq/events/" + program.GetProperty("entryRef").GetString());
                Assert.Equal(AqQrDocuments.Png(programUrl.AbsoluteUri), await programQr.Content.ReadAsByteArrayAsync());
                using var svgQr = await host.Client.GetAsync(programQrPath + "?format=svg");
                Assert.Equal(HttpStatusCode.OK, svgQr.StatusCode);
                Assert.Equal("image/svg+xml", svgQr.Content.Headers.ContentType?.MediaType);
                Assert.True(svgQr.Headers.CacheControl?.NoStore is true);
                Assert.Equal("event-program-qr.svg", svgQr.Content.Headers.ContentDisposition?.FileNameStar);
                Assert.Equal(AqQrDocuments.Svg(programUrl.AbsoluteUri), await svgQr.Content.ReadAsByteArrayAsync());
            }
            using (var guestPdf = await guest.GetAsync(programPdfPath))
                Assert.Equal(HttpStatusCode.Unauthorized, guestPdf.StatusCode);
            foreach (var invalidQuery in new[] { "?format=pdf&layout=unknown", "?format=svg&layout=poster", "?format=jpg" })
            {
                using var invalidQr = await host.Client.GetAsync(programQrPath + invalidQuery);
                Assert.Equal(HttpStatusCode.BadRequest, invalidQr.StatusCode);
            }
            var otherPublicPath = "/api/v1/public/surveys/" + otherCode;
            var otherForm = await GetAsync(guest, otherPublicPath);
            var listing = await GetAsync(guest, publicProgramPath);
            var programTitle = listing.TryGetProperty("title", out var title) ? title.GetString() : null;
            var pdfTitle = string.IsNullOrWhiteSpace(programTitle) ? "Event program" : $"Event program: {programTitle}";
            var pdfUrl = new Uri(host.Client.BaseAddress!, "/app/aq/events/" + program.GetProperty("entryRef").GetString()).AbsoluteUri;
            foreach (var layout in new[] { AqQrPrintLayout.Compact, AqQrPrintLayout.Poster })
            {
                var route = layout == AqQrPrintLayout.Poster ? programPdfPath + "&layout=poster" : programPdfPath;
                using var pdf = await host.Client.GetAsync(route);
                Assert.Equal(HttpStatusCode.OK, pdf.StatusCode);
                Assert.Equal("application/pdf", pdf.Content.Headers.ContentType?.MediaType);
                Assert.True(pdf.Headers.CacheControl?.NoStore is true);
                Assert.Equal("event-program-qr.pdf", pdf.Content.Headers.ContentDisposition?.FileNameStar);
                Assert.Equal(AqQrDocuments.Pdf([(pdfTitle, pdfUrl)], layout), await pdf.Content.ReadAsByteArrayAsync());
            }
            var publicPresentation = Assert.Single(listing.GetProperty("presentations").EnumerateArray());
            Assert.Equal(code, publicPresentation.GetProperty("surveyEntryRef").GetString());
            Assert.Equal("合成発表", publicPresentation.GetProperty("title").GetString());
            Assert.False(publicPresentation.TryGetProperty("presenterDisplayNames", out _));
            Assert.False(publicPresentation.TryGetProperty("startAt", out _));

            var shareRoute = campaignRoute + $"/qr-share?targetId={targetId:D}";
            var pngRoute = campaignRoute + $"/qr-export?format=png&targetId={targetId:D}";
            var svgRoute = campaignRoute + $"/qr-export?format=svg&targetId={targetId:D}";
            var share = await GetAsync(host.Client, shareRoute);
            using (var cache = await host.Client.GetAsync(shareRoute))
            {
                Assert.Equal(HttpStatusCode.OK, cache.StatusCode);
                Assert.True(cache.Headers.CacheControl?.NoStore is true);
            }
            using (var invalidTarget = await host.Client.GetAsync(campaignRoute + $"/qr-share?targetId={Guid.Empty:D}"))
                Assert.Equal(HttpStatusCode.BadRequest, invalidTarget.StatusCode);
            using (var unknownCampaign = await host.Client.GetAsync(core + $"/survey-campaigns/{Guid.NewGuid():D}/qr-share?targetId={targetId:D}"))
                Assert.Equal(HttpStatusCode.NotFound, unknownCampaign.StatusCode);
            Assert.Equal("合成発表", share.GetProperty("title").GetString());
            var surveyUrl = new Uri(host.Client.BaseAddress!, "/app/aq/surveys/" + code).AbsoluteUri;
            Assert.Equal(surveyUrl, share.GetProperty("surveyUrl").GetString());
            var originalGeneration = share.GetProperty("codeGenerationRef").GetGuid();
            var copyRoute = campaignRoute + $"/targets/{targetId:D}/link-copy";
            using (var rejected = await SendAsync(guest, HttpMethod.Post, copyRoute, new { codeGenerationRef = originalGeneration }))
                Assert.Equal(HttpStatusCode.Unauthorized, rejected.StatusCode);
            using (var missingGeneration = await SendAsync(host.Client, HttpMethod.Post, copyRoute, new { }))
                Assert.Equal(HttpStatusCode.BadRequest, missingGeneration.StatusCode);
            using (var emptyGeneration = await SendAsync(host.Client, HttpMethod.Post, copyRoute, new { codeGenerationRef = Guid.Empty }))
                Assert.Equal(HttpStatusCode.BadRequest, emptyGeneration.StatusCode);
            using (var wrongGeneration = await SendAsync(host.Client, HttpMethod.Post, copyRoute, new { codeGenerationRef = Guid.NewGuid() }))
                Assert.Equal(HttpStatusCode.NotFound, wrongGeneration.StatusCode);
            using (var mismatchedTarget = await SendAsync(host.Client, HttpMethod.Post,
                otherCampaignRoute + $"/targets/{targetId:D}/link-copy", new { codeGenerationRef = originalGeneration }))
                Assert.Equal(HttpStatusCode.NotFound, mismatchedTarget.StatusCode);
            using (var unexpectedUrl = await SendAsync(host.Client, HttpMethod.Post, copyRoute,
                new { codeGenerationRef = originalGeneration, url = surveyUrl }))
                Assert.Equal(HttpStatusCode.BadRequest, unexpectedUrl.StatusCode);
            var copied = await WriteAsync(host.Client, HttpMethod.Post, copyRoute, new { codeGenerationRef = originalGeneration });
            Assert.True(copied.GetBoolean());
            using (var deniedShare = await guest.GetAsync(shareRoute))
                Assert.Equal(HttpStatusCode.Unauthorized, deniedShare.StatusCode);
            using (var missingShare = await host.Client.GetAsync(campaignRoute + $"/qr-share?targetId={Guid.NewGuid():D}"))
                Assert.Equal(HttpStatusCode.NotFound, missingShare.StatusCode);
            var pngBytes = await AssertTargetQrAsync(host.Client, pngRoute, "image/png", "survey-qr.png");
            Assert.Equal(AqQrDocuments.Png(surveyUrl), pngBytes);
            Assert.Equal(pngBytes, Convert.FromBase64String(share.GetProperty("pngBase64").GetString()!));
            Assert.Equal(AqQrDocuments.Svg(surveyUrl),
                await AssertTargetQrAsync(host.Client, svgRoute, "image/svg+xml", "survey-qr.svg"));
            foreach (var path in new[] { pngRoute, svgRoute })
            {
                using var deniedDownload = await guest.GetAsync(path);
                Assert.Equal(HttpStatusCode.Unauthorized, deniedDownload.StatusCode);
            }
            foreach (var format in new[] { "png", "svg" })
            {
                using var otherCampaignDownload = await host.Client.GetAsync(
                    campaignRoute + $"/qr-export?format={format}&targetId={otherTargetId:D}");
                Assert.Equal(HttpStatusCode.NotFound, otherCampaignDownload.StatusCode);
            }
            using (var pdf = await host.Client.GetAsync(campaignRoute + "/qr-export?format=pdf"))
            {
                Assert.Equal(HttpStatusCode.OK, pdf.StatusCode);
                Assert.Equal("application/pdf", pdf.Content.Headers.ContentType?.MediaType);
                Assert.StartsWith("%PDF-1.4", Encoding.ASCII.GetString(await pdf.Content.ReadAsByteArrayAsync()), StringComparison.Ordinal);
            }

            var posterRoute = campaignRoute + "/qr-export?format=pdf&layout=poster";
            using (var poster = await host.Client.GetAsync(posterRoute + $"&targetId={targetId:D}"))
            {
                Assert.Equal(HttpStatusCode.OK, poster.StatusCode);
                Assert.True(poster.Headers.CacheControl?.NoStore is true);
                var document = await poster.Content.ReadAsStringAsync();
                Assert.Contains("/MediaBox [0 0 595 842]", document, StringComparison.Ordinal);
                Assert.Contains("BT /F1 12 Tf", document, StringComparison.Ordinal);
            }
            using (var anonymousPoster = await guest.GetAsync(posterRoute))
                Assert.Equal(HttpStatusCode.Unauthorized, anonymousPoster.StatusCode);
            using (var invalidLayout = await host.Client.GetAsync(campaignRoute + "/qr-export?format=pdf&layout=unknown"))
                Assert.Equal(HttpStatusCode.BadRequest, invalidLayout.StatusCode);

            var activeCampaign = await GetAsync(host.Client, campaignRoute);
            var unpublishedCampaign = await WriteAsync(host.Client, HttpMethod.Patch, campaignRoute, new
            {
                expectedVersionNo = activeCampaign.GetProperty("versionNo").GetInt64(),
                published = false
            });
            foreach (var path in new[] { shareRoute, pngRoute, svgRoute, campaignRoute + "/qr-export?format=pdf", posterRoute })
            {
                using var unavailableQr = await host.Client.GetAsync(path);
                Assert.Equal(HttpStatusCode.NotFound, unavailableQr.StatusCode);
            }
            using (var unavailableForm = await guest.GetAsync("/api/v1/public/surveys/" + code))
                Assert.Equal(HttpStatusCode.NotFound, unavailableForm.StatusCode);

            await WriteAsync(host.Client, HttpMethod.Patch, campaignRoute, new
            {
                expectedVersionNo = unpublishedCampaign.GetProperty("versionNo").GetInt64(),
                published = true
            });
            var restoredShare = await GetAsync(host.Client, shareRoute);
            Assert.Equal(share.GetProperty("surveyUrl").GetString(), restoredShare.GetProperty("surveyUrl").GetString());

            var previousForm = await GetAsync(guest, "/api/v1/public/surveys/" + code);
            Assert.Equal(publishedDescription, previousForm.GetProperty("descriptionMarkdown").GetString());
            var pinnedTheme = previousForm.GetProperty("theme");
            Assert.Equal("#087B65", pinnedTheme.GetProperty("actionBackground").GetString());
            Assert.Equal("spacious", pinnedTheme.GetProperty("spacing").GetString());
            Assert.False(otherForm.TryGetProperty("theme", out _));
            Assert.DoesNotContain("Protected form catalogue detail", previousForm.GetRawText());
            Assert.False(otherForm.TryGetProperty("descriptionMarkdown", out _));
            var targetRoute = $"{core}/survey-targets/{targetId:D}";
            var limited = await WriteAsync(host.Client, HttpMethod.Patch, targetRoute, new
            {
                expectedVersionNo = target.GetProperty("versionNo").GetInt64(),
                responseCapacity = new { limit = 0L }
            });
            Assert.Equal(0L, limited.GetProperty("responseCapacity").GetProperty("limit").GetInt64());
            var fullForm = await GetAsync(guest, "/api/v1/public/surveys/" + code);
            Assert.Equal("closed", fullForm.GetProperty("receptionState").GetString());
            Assert.Equal("responseCapacityExhausted", fullForm.GetProperty("receptionReason").GetString());
            var unlimited = await WriteAsync(host.Client, HttpMethod.Patch, targetRoute, new
            {
                expectedVersionNo = limited.GetProperty("versionNo").GetInt64(),
                responseCapacity = new { limit = (long?)null }
            });
            Assert.Equal(JsonValueKind.Null, unlimited.GetProperty("responseCapacity").GetProperty("limit").ValueKind);
            var stopped = await WriteAsync(host.Client, HttpMethod.Patch, targetRoute, new
            {
                expectedVersionNo = unlimited.GetProperty("versionNo").GetInt64(),
                receptionStopped = true,
                requiresConfirmation = true
            });
            Assert.False(stopped.GetProperty("settings").GetProperty("resultsStopped").GetBoolean());
            var pausedForm = await GetAsync(guest, "/api/v1/public/surveys/" + code);
            Assert.Equal("manualStop", pausedForm.GetProperty("receptionReason").GetString());
            Assert.True(pausedForm.GetProperty("requiresConfirmation").GetBoolean());
            var pausedReadiness = await GetAsync(host.Client, eventRoute + "/program-readiness");
            Assert.True(pausedReadiness.GetProperty("ready").GetBoolean());
            var stoppedIssue = Assert.Single(pausedReadiness.GetProperty("issues").EnumerateArray(), issue =>
                issue.GetProperty("code").GetString() == "ProgramTargetReceptionDisabled");
            Assert.False(stoppedIssue.GetProperty("blocking").GetBoolean());
            Assert.Equal(presentationId, stoppedIssue.GetProperty("presentationId").GetGuid());
            var resumed = await WriteAsync(host.Client, HttpMethod.Patch, targetRoute, new
            {
                expectedVersionNo = stopped.GetProperty("versionNo").GetInt64(),
                receptionStopped = false
            });
            Assert.True(resumed.GetProperty("settings").GetProperty("requiresConfirmation").GetBoolean());
            var resumedForm = await GetAsync(guest, "/api/v1/public/surveys/" + code);
            Assert.Equal("open", resumedForm.GetProperty("receptionState").GetString());
            var resumedReadiness = await GetAsync(host.Client, eventRoute + "/program-readiness");
            Assert.True(resumedReadiness.GetProperty("ready").GetBoolean());
            Assert.DoesNotContain(resumedReadiness.GetProperty("issues").EnumerateArray(), issue =>
                issue.GetProperty("code").GetString() == "ProgramTargetReceptionDisabled");
            var rotation = await WriteAsync(host.Client, HttpMethod.Post, targetRoute + "/public-code/rotate", new
            {
                expectedVersionNo = resumed.GetProperty("versionNo").GetInt64()
            });
            var newCode = rotation.GetProperty("entryRef").GetString();
            Assert.NotEqual(code, newCode);
            var rotatedShare = await GetAsync(host.Client, shareRoute);
            var rotatedUrl = new Uri(host.Client.BaseAddress!, "/app/aq/surveys/" + newCode).AbsoluteUri;
            Assert.Equal(rotatedUrl, rotatedShare.GetProperty("surveyUrl").GetString());
            Assert.NotEqual(originalGeneration, rotatedShare.GetProperty("codeGenerationRef").GetGuid());
            using (var staleCopy = await SendAsync(host.Client, HttpMethod.Post, copyRoute,
                new { codeGenerationRef = originalGeneration }))
                Assert.Equal(HttpStatusCode.NotFound, staleCopy.StatusCode);
            Assert.Equal(AqQrDocuments.Png(rotatedUrl),
                await AssertTargetQrAsync(host.Client, pngRoute, "image/png", "survey-qr.png"));
            Assert.Equal(AqQrDocuments.Svg(rotatedUrl),
                await AssertTargetQrAsync(host.Client, svgRoute, "image/svg+xml", "survey-qr.svg"));
            Assert.NotEqual(share.GetProperty("pngBase64").GetString(), rotatedShare.GetProperty("pngBase64").GetString());
            using (var revoked = await guest.GetAsync("/api/v1/public/surveys/" + code))
                Assert.Equal(HttpStatusCode.NotFound, revoked.StatusCode);
            var currentForm = await GetAsync(guest, "/api/v1/public/surveys/" + newCode);
            Assert.Equal(publishedDescription, currentForm.GetProperty("descriptionMarkdown").GetString());
            Assert.Equal(previousForm.GetProperty("versionRef").GetString(), currentForm.GetProperty("versionRef").GetString());
            Assert.Equal(previousForm.GetProperty("schemaDigest").GetString(), currentForm.GetProperty("schemaDigest").GetString());
            Assert.Equal(previousForm.GetProperty("localMarkerKey").GetString(), currentForm.GetProperty("localMarkerKey").GetString());
            Assert.NotEqual(otherForm.GetProperty("localMarkerKey").GetString(), currentForm.GetProperty("localMarkerKey").GetString());
            var rotatedProgram = await GetAsync(guest, publicProgramPath);
            Assert.Equal(newCode, Assert.Single(rotatedProgram.GetProperty("presentations").EnumerateArray())
                .GetProperty("surveyEntryRef").GetString());
            await WriteAsync(host.Client, HttpMethod.Post, targetRoute + "/question-set-versions", new
            {
                expectedVersionNo = rotation.GetProperty("versionNo").GetInt64(),
                action = "publish",
                fields = new[] { new { fieldKey = "note", label = "Synthetic note", type = "text", required = false } }
            }, HttpStatusCode.Created);
            var republished = await GetAsync(guest, "/api/v1/public/surveys/" + newCode);
            Assert.NotEqual(currentForm.GetProperty("versionRef").GetString(), republished.GetProperty("versionRef").GetString());
            Assert.Equal(publishedDescription, republished.GetProperty("descriptionMarkdown").GetString());
            Assert.Equal(pinnedTheme.GetRawText(), republished.GetProperty("theme").GetRawText());
            var republishedTarget = await GetAsync(host.Client, targetRoute);
            var themeDraftRoute = targetRoute + "/question-draft";
            AqFormField[] themeDraftFields = [new("note", "Synthetic note", "text", false, null, null)];
            using (var targetBranch = await SendAsync(host.Client, HttpMethod.Put, themeDraftRoute,
                new AqReplaceQuestionDraftRequest(0, themeDraftFields, Branch: new(null))))
            {
                Assert.Equal(HttpStatusCode.BadRequest, targetBranch.StatusCode);
                Assert.Contains("common survey draft", await targetBranch.Content.ReadAsStringAsync());
            }
            var initialThemeDraft = await WriteAsync(host.Client, HttpMethod.Put, themeDraftRoute,
                new AqReplaceQuestionDraftRequest(0, themeDraftFields));
            var previousThemeRevision = initialThemeDraft.GetProperty("revision").GetInt64();
            var themeChange = new AqReplaceQuestionDraftRequest(previousThemeRevision, themeDraftFields, Appearance: new("event"));
            using (var deniedThemeEdit = await SendAsync(guest, HttpMethod.Put, themeDraftRoute, themeChange))
                Assert.Equal(HttpStatusCode.Unauthorized, deniedThemeEdit.StatusCode);
            using (var invalidThemeEdit = await SendAsync(host.Client, HttpMethod.Put, themeDraftRoute,
                themeChange with { Appearance = new("custom") }))
                Assert.Equal(HttpStatusCode.BadRequest, invalidThemeEdit.StatusCode);
            var customTheme = new AqCustomDraftTheme("#FFFFFF", "#29374C", "#087B65", "#FFFFFF",
                "light", "systemSerif", "small", "spacious");
            var customChange = themeChange with { Appearance = new("custom", customTheme) };
            using (var invalidCustom = await SendAsync(host.Client, HttpMethod.Put, themeDraftRoute,
                customChange with { Appearance = new("custom", customTheme with { Text = "#FFFFFF" }) }))
                Assert.Equal(HttpStatusCode.BadRequest, invalidCustom.StatusCode);
            var custom = await WriteAsync(host.Client, HttpMethod.Put, themeDraftRoute, customChange);
            var customRevision = custom.GetProperty("revision").GetInt64();
            Assert.Equal(previousThemeRevision + 1, customRevision);
            Assert.Equal("#087B65", custom.GetProperty("customTheme").GetProperty("actionBackground").GetString());
            Assert.False(custom.TryGetProperty("publicThemePreset", out _));
            await using (var proposalDb = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database))
            {
                var stored = await proposalDb.Set<SurveyQuestionDraft>().SingleAsync(candidate => candidate.SurveyTargetId == targetId &&
                    candidate.ArchivedAtUtc == null);
                using var envelope = JsonDocument.Parse(stored.QuestionsJson);
                Assert.Equal(1, envelope.RootElement.GetProperty("ThemeDraftVersion").GetInt32());
                Assert.Throws<JsonException>(() => envelope.RootElement.GetProperty("Questions").Deserialize<SurveyDraftQuestion[]>());
            }
            var compatibleSave = await WriteAsync(host.Client, HttpMethod.Put, themeDraftRoute,
                new AqReplaceQuestionDraftRequest(customRevision, themeDraftFields));
            Assert.Equal(customRevision, compatibleSave.GetProperty("revision").GetInt64());
            Assert.Equal(custom.GetProperty("customTheme").GetRawText(), compatibleSave.GetProperty("customTheme").GetRawText());
            var customPublished = await SendAsync(host.Client, HttpMethod.Post, targetRoute + "/question-set-versions",
                new AqPublishQuestionVersionRequest(republishedTarget.GetProperty("versionNo").GetInt64(),
                    "publish", null, "Review a custom proposal", [new("note", "note")], customRevision));
            using (customPublished)
                Assert.Equal(HttpStatusCode.Conflict, customPublished.StatusCode);
            Assert.Equal(pinnedTheme.GetRawText(), (await GetAsync(guest, "/api/v1/public/surveys/" + newCode))
                .GetProperty("theme").GetRawText());

            var themeDraft = await WriteAsync(host.Client, HttpMethod.Put, themeDraftRoute, themeChange with { ExpectedVersionNo = customRevision });
            var themeRevision = themeDraft.GetProperty("revision").GetInt64();
            Assert.Equal(customRevision + 1, themeRevision);
            Assert.Equal("event", (await GetAsync(host.Client, themeDraftRoute)).GetProperty("publicThemePreset").GetString());
            var olderClient = await WriteAsync(host.Client, HttpMethod.Put, themeDraftRoute,
                new AqReplaceQuestionDraftRequest(themeRevision, themeDraftFields));
            Assert.Equal(themeRevision, olderClient.GetProperty("revision").GetInt64());
            Assert.Equal("event", olderClient.GetProperty("publicThemePreset").GetString());
            var beforeThemePublication = await GetAsync(guest, "/api/v1/public/surveys/" + newCode);
            Assert.Equal(pinnedTheme.GetRawText(), beforeThemePublication.GetProperty("theme").GetRawText());

            var appearanceRoute = targetRoute + "/pinned-appearance";
            var pinnedVersionNo = republishedTarget.GetProperty("versionNo").GetInt64();
            var pinnedAppearanceRoute = appearanceRoute + $"?expectedVersionNo={pinnedVersionNo}";
            using (var appearance = await host.Client.GetAsync(pinnedAppearanceRoute))
            {
                Assert.Equal(HttpStatusCode.OK, appearance.StatusCode);
                Assert.True(appearance.Headers.CacheControl?.NoStore is true);
                using var payload = JsonDocument.Parse(await appearance.Content.ReadAsStringAsync());
                var data = payload.RootElement.GetProperty("data");
                Assert.Equal(pinnedVersionNo, data.GetProperty("targetVersionNo").GetInt64());
                Assert.Equal("#087B65", data.GetProperty("theme").GetProperty("actionBackground").GetString());
                Assert.False(data.TryGetProperty("descriptionMarkdown", out _));
            }
            using (var guestAppearance = await guest.GetAsync(pinnedAppearanceRoute))
                Assert.Equal(HttpStatusCode.Unauthorized, guestAppearance.StatusCode);

            var workspaceAppearanceRoute = $"{core}/workspaces/{project.WorkspaceId:D}/survey-appearance";
            using (var missingWorkspaceAuthority = await host.Client.GetAsync(workspaceAppearanceRoute))
                Assert.Equal(HttpStatusCode.NotFound, missingWorkspaceAuthority.StatusCode);
            await using var workspaceDb = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var workspaceMember = await workspaceDb.WorkspaceMembers.SingleAsync(member =>
                member.WorkspaceId == project.WorkspaceId && member.UserId == host.Actor.Id);
            var initialWorkspaceRole = workspaceMember.Role;
            workspaceMember.Role = WorkspaceRole.Admin;
            await workspaceDb.SaveChangesAsync();

            var workspaceAppearance = await WriteAsync(host.Client, HttpMethod.Put, workspaceAppearanceRoute,
                new { expectedRevision = 0, overrides = new { font = "systemSans", radius = "large" } });
            Assert.Equal(1, workspaceAppearance.GetProperty("revision").GetInt64());
            Assert.Equal("workspace", workspaceAppearance.GetProperty("sources").GetProperty("font").GetString());
            using (var staleWorkspace = await SendAsync(host.Client, HttpMethod.Put, workspaceAppearanceRoute,
                new { expectedRevision = 0, overrides = new Dictionary<string, string>() }))
                Assert.Equal(HttpStatusCode.Conflict, staleWorkspace.StatusCode);
            workspaceMember.Role = initialWorkspaceRole;
            await workspaceDb.SaveChangesAsync();

            var eventAppearanceRoute = eventRoute + "/survey-appearance";
            var inheritedAppearanceRoute = targetRoute + $"/inherited-appearance?expectedVersionNo={pinnedVersionNo}";
            Assert.Equal(0, (await GetAsync(host.Client, eventAppearanceRoute)).GetProperty("revision").GetInt64());
            var baselineInherited = await GetAsync(host.Client, inheritedAppearanceRoute);
            Assert.Equal("workspace", baselineInherited.GetProperty("sources").GetProperty("font").GetString());
            Assert.Equal("default", baselineInherited.GetProperty("sources").GetProperty("mode").GetString());
            using (var guestAppearance = await guest.GetAsync(inheritedAppearanceRoute))
                Assert.Equal(HttpStatusCode.Unauthorized, guestAppearance.StatusCode);

            using (var invalidLayer = await SendAsync(host.Client, HttpMethod.Put, eventAppearanceRoute,
                new { expectedRevision = 0, overrides = new { logo = "unsupported" } }))
                Assert.Equal(HttpStatusCode.BadRequest, invalidLayer.StatusCode);
            var eventOverride = new { expectedRevision = 0, overrides = new { font = "systemSerif", mode = "dark" } };
            var eventAppearance = await WriteAsync(host.Client, HttpMethod.Put, eventAppearanceRoute, eventOverride);
            Assert.Equal(1, eventAppearance.GetProperty("revision").GetInt64());
            using (var staleLayer = await SendAsync(host.Client, HttpMethod.Put, eventAppearanceRoute, eventOverride))
                Assert.Equal(HttpStatusCode.Conflict, staleLayer.StatusCode);
            using var inheritedResponse = await host.Client.GetAsync(inheritedAppearanceRoute);
            Assert.Equal(HttpStatusCode.OK, inheritedResponse.StatusCode);
            Assert.True(inheritedResponse.Headers.CacheControl?.NoStore is true);
            using var inheritedPayload = JsonDocument.Parse(await inheritedResponse.Content.ReadAsStringAsync());
            var inherited = inheritedPayload.RootElement.GetProperty("data");
            Assert.Equal(1, inherited.GetProperty("eventAppearanceRevision").GetInt64());
            Assert.Equal("systemSerif", inherited.GetProperty("tokens").GetProperty("font").GetString());
            Assert.Equal("event", inherited.GetProperty("sources").GetProperty("font").GetString());
            Assert.Equal(1, inherited.GetProperty("workspaceAppearanceRevision").GetInt64());
            Assert.Equal("workspace", inherited.GetProperty("sources").GetProperty("radius").GetString());
            Assert.Equal("default", inherited.GetProperty("sources").GetProperty("background").GetString());
            Assert.False(inherited.GetProperty("tokens").TryGetProperty("logo", out _));
            Assert.Equal(pinnedTheme.GetRawText(), (await GetAsync(guest, "/api/v1/public/surveys/" + newCode))
                .GetProperty("theme").GetRawText());

            var clearedLayer = await WriteAsync(host.Client, HttpMethod.Put, eventAppearanceRoute,
                new { expectedRevision = 1, overrides = new Dictionary<string, string>() });
            Assert.Equal(2, clearedLayer.GetProperty("revision").GetInt64());
            var clearedInherited = await GetAsync(host.Client, inheritedAppearanceRoute);
            Assert.Equal("workspace", clearedInherited.GetProperty("sources").GetProperty("font").GetString());
            Assert.Equal("systemSans", clearedInherited.GetProperty("tokens").GetProperty("font").GetString());
            workspaceMember.Role = WorkspaceRole.Admin;
            await workspaceDb.SaveChangesAsync();
            await WriteAsync(host.Client, HttpMethod.Put, workspaceAppearanceRoute,
                new { expectedRevision = 1, overrides = new Dictionary<string, string>() });
            var clearedWorkspace = await GetAsync(host.Client, inheritedAppearanceRoute);
            Assert.Equal("default", clearedWorkspace.GetProperty("sources").GetProperty("font").GetString());

            var publishTheme = new AqPublishQuestionVersionRequest(republishedTarget.GetProperty("versionNo").GetInt64(),
                "publish", null, "Change preset without changing the answer contract", [new("note", "note")], themeRevision);
            var targetVersionsRoute = targetRoute + "/question-set-versions";
            await using (var grantDb = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database))
            {
                var manageGrant = await grantDb.Set<CapabilityGrant>().SingleAsync(grant =>
                    grant.SubjectUserId == host.Actor.Id && grant.ScopeId == project.WorkspaceId &&
                    grant.CapabilityKey == "survey.manage");
                manageGrant.RevokedAt = DateTimeOffset.UtcNow;
                await grantDb.SaveChangesAsync();
                using (var deniedWorkspaceAppearance = await host.Client.GetAsync(workspaceAppearanceRoute))
                    Assert.Equal(HttpStatusCode.NotFound, deniedWorkspaceAppearance.StatusCode);
                using (var deniedEventAppearance = await host.Client.GetAsync(eventAppearanceRoute))
                    Assert.Equal(HttpStatusCode.NotFound, deniedEventAppearance.StatusCode);
                using (var deniedInheritedAppearance = await host.Client.GetAsync(inheritedAppearanceRoute))
                    Assert.Equal(HttpStatusCode.NotFound, deniedInheritedAppearance.StatusCode);
                using (var revokedAppearance = await host.Client.GetAsync(pinnedAppearanceRoute))
                    Assert.Equal(HttpStatusCode.NotFound, revokedAppearance.StatusCode);
                Assert.Equal(themeRevision, (await GetAsync(host.Client, themeDraftRoute)).GetProperty("revision").GetInt64());
                using (var editOnly = await SendAsync(host.Client, HttpMethod.Put, themeDraftRoute,
                    new AqReplaceQuestionDraftRequest(themeRevision, themeDraftFields, Appearance: new("business"))))
                    Assert.Equal(HttpStatusCode.NotFound, editOnly.StatusCode);
                using (var editOnly = await SendAsync(host.Client, HttpMethod.Post, targetVersionsRoute, publishTheme))
                    Assert.Equal(HttpStatusCode.NotFound, editOnly.StatusCode);
                manageGrant.RevokedAt = null;
                await grantDb.SaveChangesAsync();
            }
            workspaceMember.Role = initialWorkspaceRole;
            await workspaceDb.SaveChangesAsync();
            using (var staleThemePublication = await SendAsync(host.Client, HttpMethod.Post, targetVersionsRoute,
                publishTheme with { ExpectedDraftRevision = previousThemeRevision }))
                Assert.Equal(HttpStatusCode.Conflict, staleThemePublication.StatusCode);
            var themedVersion = await WriteAsync(host.Client, HttpMethod.Post, targetVersionsRoute, publishTheme, HttpStatusCode.Created);
            var themedForm = await GetAsync(guest, "/api/v1/public/surveys/" + newCode);
            Assert.NotEqual(republished.GetProperty("versionRef").GetString(), themedForm.GetProperty("versionRef").GetString());
            Assert.Equal(republished.GetProperty("schemaDigest").GetString(), themedForm.GetProperty("schemaDigest").GetString());
            Assert.Equal(publishedDescription, themedForm.GetProperty("descriptionMarkdown").GetString());
            Assert.Equal("#6753BD", themedForm.GetProperty("theme").GetProperty("actionBackground").GetString());
            republishedTarget = await GetAsync(host.Client, targetRoute);
            using (var staleAppearance = await host.Client.GetAsync(pinnedAppearanceRoute))
                Assert.Equal(HttpStatusCode.Conflict, staleAppearance.StatusCode);
            var newPinnedAppearance = await GetAsync(host.Client, appearanceRoute +
                $"?expectedVersionNo={republishedTarget.GetProperty("versionNo").GetInt64()}");
            Assert.Equal("#6753BD", newPinnedAppearance.GetProperty("theme").GetProperty("actionBackground").GetString());
            await WriteAsync(host.Client, HttpMethod.Post, targetRoute + "/public-code/revoke", new
            {
                expectedVersionNo = republishedTarget.GetProperty("versionNo").GetInt64()
            });
            using (var revoked = await guest.GetAsync("/api/v1/public/surveys/" + newCode))
                Assert.Equal(HttpStatusCode.NotFound, revoked.StatusCode);
            var revokedReadiness = await GetAsync(host.Client, eventRoute + "/program-readiness");
            Assert.False(revokedReadiness.GetProperty("ready").GetBoolean());
            Assert.Contains(revokedReadiness.GetProperty("issues").EnumerateArray(), issue =>
                issue.GetProperty("code").GetString() == "ProgramTargetLinkMissing" && issue.GetProperty("blocking").GetBoolean());

            foreach (var path in new[] { shareRoute, pngRoute, svgRoute })
            {
                using var revokedQr = await host.Client.GetAsync(path);
                Assert.Equal(HttpStatusCode.NotFound, revokedQr.StatusCode);
            }

            var revokedProgram = await GetAsync(guest, publicProgramPath);
            Assert.Empty(revokedProgram.GetProperty("presentations").EnumerateArray());
            var remainingForm = await GetAsync(guest, otherPublicPath);
            Assert.Equal(otherForm.GetProperty("localMarkerKey").GetString(), remainingForm.GetProperty("localMarkerKey").GetString());
            var currentProgramSettings = await GetAsync(host.Client, eventRoute + "/feedback-settings");
            await WriteAsync(host.Client, HttpMethod.Post, eventRoute + "/program-code/revoke", new
            {
                expectedVersionNo = currentProgramSettings.GetProperty("versionNo").GetInt64()
            });
            using (var revokedProgramShare = await host.Client.GetAsync(programSharePath))
                Assert.Equal(HttpStatusCode.NotFound, revokedProgramShare.StatusCode);
            using (var revokedQr = await host.Client.GetAsync(programQrPath))
                Assert.Equal(HttpStatusCode.NotFound, revokedQr.StatusCode);
            using (var revokedSvgQr = await host.Client.GetAsync(programQrPath + "?format=svg"))
                Assert.Equal(HttpStatusCode.NotFound, revokedSvgQr.StatusCode);
            using (var revokedPdf = await host.Client.GetAsync(programPdfPath + "&layout=poster"))
                Assert.Equal(HttpStatusCode.NotFound, revokedPdf.StatusCode);
            using (var revokedLink = await guest.GetAsync(publicProgramPath))
                Assert.Equal(HttpStatusCode.NotFound, revokedLink.StatusCode);

            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var oldDesign = await db.Set<PublishedSurveySchema>().AsNoTracking().SingleAsync(row =>
                row.SurveyTargetId == targetId && row.VersionRef == republished.GetProperty("versionRef").GetString());
            var storedTarget = await db.Set<SurveyTarget>().AsNoTracking().SingleAsync(row => row.Id == targetId);
            var oldAppearance = PublishedSurveyAppearance.ReadSnapshot(storedTarget, oldDesign,
                Assert.IsType<string>(oldDesign.AppearanceSnapshotJson));
            Assert.Equal(FormDesignColor.Parse("#087B65"), oldAppearance.Theme.ActionBackground);
            Assert.Equal(publishedDescription, oldAppearance.DescriptionMarkdown);
            var newDesign = await db.Set<PublishedSurveySchema>().AsNoTracking().SingleAsync(row =>
                row.SurveyTargetId == targetId && row.VersionRef == themedForm.GetProperty("versionRef").GetString());
            var originalNote = await db.Set<FormFieldDefinition>().SingleAsync(row =>
                row.TargetQuestionSetVersionId == oldDesign.TargetQuestionSetVersionId && row.FieldKey == "note");
            var republishedNote = await db.Set<FormFieldDefinition>().SingleAsync(row =>
                row.TargetQuestionSetVersionId == newDesign.TargetQuestionSetVersionId && row.FieldKey == "note");
            Assert.Equal(originalNote.Id, republishedNote.CompatiblePreviousFieldId);
            var themeAudit = await db.AuditLogs.SingleAsync(row => row.Action == "aq.target.questions.publish" &&
                row.EntityId == themedVersion.GetProperty("id").GetGuid());
            using var themeAuditMetadata = JsonDocument.Parse(themeAudit.MetadataJson!);
            Assert.Equal(themeRevision, themeAuditMetadata.RootElement.GetProperty("reviewedDraftRevision").GetInt64());
            Assert.Equal("event", themeAuditMetadata.RootElement.GetProperty("publicThemePreset").GetString());
            var storedSelection = await db.Set<SurveyProgramEntry>().SingleAsync(x => x.PresentationId == presentationId);
            Assert.Equal(targetId, storedSelection.SurveyTargetId);
            Assert.Equal(2, await db.Set<SurveyPublicCode>().CountAsync(x => x.SurveyTargetId == targetId && x.RevokedAtUtc.HasValue));
            Assert.Equal(2, await db.Set<PresentationParticipant>().CountAsync(x => x.PresentationId == presentationId));

            var generated = await db.AuditLogs.AsNoTracking()
                .Where(row => row.Action == "aq.distribution.qr.generate").ToArrayAsync();
            foreach (var row in generated)
            {
                Assert.Equal(host.Actor.Id, row.ActorUserId);
                Assert.Equal(project.TenantId, row.TenantId);
                Assert.Equal(project.WorkspaceId, row.WorkspaceId);
                Assert.Equal(project.GroupId, row.GroupId);
                Assert.Equal(project.Id, row.ProjectId);
            }
            var history = generated.Select(row =>
            {
                using var metadata = JsonDocument.Parse(row.MetadataJson!);
                var payload = metadata.RootElement;
                Assert.Equal(["codeGenerationRefs", "format", "outcome"],
                    payload.EnumerateObject().Select(property => property.Name).Order());
                Assert.Equal("generated", payload.GetProperty("outcome").GetString());
                var references = payload.GetProperty("codeGenerationRefs").EnumerateArray().Select(value => value.GetGuid()).ToArray();
                return (row.EntityType, row.EntityId, Format: payload.GetProperty("format").GetString(), References: references);
            }).ToArray();
            Assert.Equal(["pdf", "pdf", "png", "preview", "svg"], history
                .Where(row => row.EntityType == nameof(ActivityEvent) && row.EntityId == activity.Id)
                .Select(row => row.Format).Order());
            Assert.Equal(["pdf", "png", "png", "preview", "preview", "preview", "preview", "svg", "svg"], history
                .Where(row => row.EntityType == nameof(SurveyTarget) && row.EntityId == targetId)
                .Select(row => row.Format).Order());
            var batchGeneration = Assert.Single(history, row => row.EntityType == nameof(SurveyCampaign));
            Assert.Equal((campaignId, "pdf"), (batchGeneration.EntityId!.Value, batchGeneration.Format));
            var recordedTargetCodes = history.Where(row => row.EntityType == nameof(SurveyTarget) && row.EntityId == targetId)
                .Select(row => Assert.Single(row.References)).Distinct().Order();
            var expectedTargetCodes = await db.Set<SurveyPublicCode>().Where(row => row.SurveyTargetId == targetId)
                .Select(row => row.Id).ToArrayAsync();
            Assert.Equal(expectedTargetCodes.Order(), recordedTargetCodes);
            Assert.Contains(Assert.Single(batchGeneration.References), expectedTargetCodes);
            Assert.Equal(15, history.Length);

            var historyRoute = campaignRoute + "/qr-history";
            var completeHistory = await GetAsync(host.Client, historyRoute + $"?targetId={targetId:D}");
            var copy = Assert.Single(completeHistory.GetProperty("items").EnumerateArray(),
                row => row.GetProperty("outcome").GetString() == "browser-reported-copy");
            Assert.Equal("url", copy.GetProperty("format").GetString());
            Assert.Equal(host.Actor.Id, copy.GetProperty("actorRef").GetGuid());
            Assert.Equal(originalGeneration, Assert.Single(copy.GetProperty("codeGenerationRefs").EnumerateArray()).GetGuid());
            Assert.DoesNotContain(surveyUrl, copy.GetRawText(), StringComparison.Ordinal);
            var targetHistory = await GetAsync(host.Client, historyRoute + $"?targetId={targetId:D}&pageSize=2");
            Assert.Equal(2, targetHistory.GetProperty("items").GetArrayLength());
            Assert.DoesNotContain(code, targetHistory.GetRawText(), StringComparison.Ordinal);
            Assert.DoesNotContain(newCode!, targetHistory.GetRawText(), StringComparison.Ordinal);
            Assert.All(targetHistory.GetProperty("items").EnumerateArray(), item =>
            {
                Assert.Equal(host.Actor.Id, item.GetProperty("actorRef").GetGuid());
                Assert.Contains(Assert.Single(item.GetProperty("codeGenerationRefs").EnumerateArray()).GetGuid(), expectedTargetCodes);
            });
            var historyCursor = Uri.EscapeDataString(targetHistory.GetProperty("nextCursor").GetString()!);
            using (var wrongCursor = await host.Client.GetAsync(historyRoute + "?cursor=" + historyCursor))
                Assert.Equal(HttpStatusCode.BadRequest, wrongCursor.StatusCode);
            using (var unknownTarget = await host.Client.GetAsync(historyRoute + $"?targetId={Guid.NewGuid():D}"))
                Assert.Equal(HttpStatusCode.NotFound, unknownTarget.StatusCode);
            var batch = await GetAsync(host.Client, historyRoute);
            var batchItem = Assert.Single(batch.GetProperty("items").EnumerateArray());
            Assert.Equal("pdf", batchItem.GetProperty("format").GetString());
            Assert.Equal(host.Actor.Id, batchItem.GetProperty("actorRef").GetGuid());
            Assert.Equal(Assert.Single(batchGeneration.References),
                Assert.Single(batchItem.GetProperty("codeGenerationRefs").EnumerateArray()).GetGuid());
            await AssertProgramHistoryIsolationAsync(database, host, guest, project, activity.Id, eventRoute + "/program-code/qr-history");
        });

    [PostgreSqlFact]
    public Task RosterPreviewDoesNotWriteAndCommitUsesConfirmedSourceVersionAndIdempotency() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            const string core = "/api/v1/core";
            var eventRoute = $"{core}/events/{activity.Id:D}";
            await GrantOperatorAsync(database, host, project);
            await host.LoginAsync();
            var created = await CreatePresentationAsync(host.Client, eventRoute, activity, "Synthetic CSV roster target");
            var presentationId = created.GetProperty("presentation").GetProperty("id").GetGuid();
            var participants = $"{core}/presentations/{presentationId:D}/participants";
            var before = await GetAsync(host.Client, participants);
            var originalVersion = before.GetProperty("versionNo").GetInt64();
            Assert.Empty(before.GetProperty("assignments").EnumerateArray());

            var header = "presentationId,role,personRef,pendingRosterRef\n";
            var row = $"{presentationId:D},reviewer,{host.Actor.Id:D},\n";
            foreach (var shape in new[] { "missing-file", "extra-field", "duplicate-file" })
            {
                using var malformed = new MultipartFormDataContent();
                if (shape != "missing-file")
                    malformed.Add(new StringContent(header + row, Encoding.UTF8, "text/csv"), "file", "synthetic-roster.csv");
                if (shape == "duplicate-file")
                    malformed.Add(new StringContent(header + row, Encoding.UTF8, "text/csv"), "file", "duplicate.csv");
                else
                    malformed.Add(new StringContent("synthetic"), "unexpected");
                using var request = new HttpRequestMessage(HttpMethod.Post, eventRoute + "/presentations/import-preview");
                request.Content = malformed;
                request.Headers.Add(SecurityOptions.CsrfHeaderName, await ReadCsrfAsync(host.Client));
                using var response = await host.Client.SendAsync(request);
                Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
                using var errorDocument = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
                Assert.Equal("ValidationFailed", errorDocument.RootElement.GetProperty("error").GetProperty("code").GetString());
            }
            var duplicates = await PreviewAsync(host.Client, eventRoute, header + row + row);
            Assert.Equal(JsonValueKind.Null, duplicates.GetProperty("previewRef").ValueKind);
            Assert.Equal("DuplicateAssignment", Assert.Single(duplicates.GetProperty("diagnostics").EnumerateArray())
                .GetProperty("code").GetString());
            var invalid = await PreviewAsync(host.Client, eventRoute, header + $"{presentationId:D},unrecognized,{host.Actor.Id:D},\n");
            Assert.Equal(JsonValueKind.Null, invalid.GetProperty("previewRef").ValueKind);
            Assert.Equal("InvalidRosterRow", Assert.Single(invalid.GetProperty("diagnostics").EnumerateArray())
                .GetProperty("code").GetString());

            var preview = await PreviewAsync(host.Client, eventRoute, header + row);
            Assert.Empty(preview.GetProperty("diagnostics").EnumerateArray());
            var proposed = Assert.Single(preview.GetProperty("proposedAssignments").EnumerateArray());
            Assert.Equal(2, proposed.GetProperty("row").GetInt32());
            Assert.Equal(presentationId, proposed.GetProperty("presentationId").GetGuid());
            Assert.Equal("reviewer", proposed.GetProperty("role").GetString());
            Assert.Equal(host.Actor.Id, proposed.GetProperty("personRef").GetGuid());
            var version = Assert.Single(preview.GetProperty("expectedSourceVersions").EnumerateArray());
            Assert.Equal(originalVersion, version.GetProperty("versionNo").GetInt64());
            var untouched = await GetAsync(host.Client, participants);
            Assert.Empty(untouched.GetProperty("assignments").EnumerateArray());
            Assert.Equal(originalVersion, untouched.GetProperty("versionNo").GetInt64());

            var accepted = new
            {
                previewRef = preview.GetProperty("previewRef").GetString(),
                confirmedAssignments = new[]
                {
                    new AqRosterConfirmation(2, new AqParticipantAssignment("reviewer", host.Actor.Id), PendingPresenter: null)
                },
                expectedSourceVersions = preview.GetProperty("expectedSourceVersions")
            };
            var commitRoute = eventRoute + "/presentations/import-commit";
            const string key = "synthetic-roster-intent";
            var committed = await WriteAsync(host.Client, HttpMethod.Post, commitRoute, accepted, idempotencyKey: key);
            Assert.Equal(1, committed.GetProperty("presentationsUpdated").GetInt32());
            Assert.Equal(1, committed.GetProperty("assignmentsApplied").GetInt32());
            var replay = await WriteAsync(host.Client, HttpMethod.Post, commitRoute, accepted, idempotencyKey: key);
            Assert.Equal(committed.GetRawText(), replay.GetRawText());
            using (var stale = await SendAsync(host.Client, HttpMethod.Post, commitRoute, accepted, "synthetic-roster-other"))
                Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);

            var final = await GetAsync(host.Client, participants);
            var reviewer = Assert.Single(final.GetProperty("assignments").EnumerateArray());
            Assert.Equal("reviewer", reviewer.GetProperty("role").GetString());
            Assert.Equal(host.Actor.Id, reviewer.GetProperty("personRef").GetGuid());
            Assert.Equal(originalVersion + 1, final.GetProperty("versionNo").GetInt64());
            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            Assert.Equal(1, await db.Set<PresentationParticipant>().CountAsync(x => x.PresentationId == presentationId));
        });

    [PostgreSqlFact]
    public Task PresentationSearchUsesAnAuthorizedEventAndKeepsTheQueryAcrossPages() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var eventRoute = $"/api/v1/core/events/{activity.Id:D}";
            var presentations = eventRoute + "/presentations";
            await host.LoginAsync();
            using (var denied = await host.Client.GetAsync(presentations + "?search=poster"))
                Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);

            await GrantOperatorAsync(database, host, project);
            var first = await CreatePresentationAsync(host.Client, eventRoute, activity, "Poster session");
            var second = await WriteAsync(host.Client, HttpMethod.Post, presentations, new
            {
                schedule = new AqPresentationSchedule("Room introduction", activity.StartsAt, activity.EndsAt, "POSTER hall"),
            }, HttpStatusCode.Created);
            await CreatePresentationAsync(host.Client, eventRoute, activity, "Other session");

            var firstPage = await GetAsync(host.Client, presentations + "?search=%20POSTER%20&pageSize=1");
            var cursor = Uri.EscapeDataString(firstPage.GetProperty("nextCursor").GetString()!);
            var nextPage = await GetAsync(host.Client, presentations + "?search=poster&pageSize=1&cursor=" + cursor);
            var actual = new[] { firstPage, nextPage }.Select(page =>
                Assert.Single(page.GetProperty("items").EnumerateArray()).GetProperty("presentation").GetProperty("id").GetGuid());
            var expected = new[] { first, second }.Select(row => row.GetProperty("presentation").GetProperty("id").GetGuid());
            Assert.Equal(expected.Order(), actual.Order());
            Assert.False(nextPage.TryGetProperty("nextCursor", out var next) && next.ValueKind != JsonValueKind.Null);

            using (var different = await host.Client.GetAsync(presentations + "?search=other&cursor=" + cursor))
                Assert.Equal(HttpStatusCode.BadRequest, different.StatusCode);
            using (var unfiltered = await host.Client.GetAsync(presentations + "?cursor=" + cursor))
                Assert.Equal(HttpStatusCode.BadRequest, unfiltered.StatusCode);
            using (var tooLong = await host.Client.GetAsync(presentations + "?search=" + new string('a', 101)))
                Assert.Equal(HttpStatusCode.BadRequest, tooLong.StatusCode);
        });

    [PostgreSqlFact]
    public Task RosterPreviewRejectsUnexpectedFormFieldsAtTheHttpBoundary() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (_, host, _, activity) =>
        {
            await host.LoginAsync();
            using var multipart = new MultipartFormDataContent();
            multipart.Add(new StringContent("presentationId,role,personRef,pendingRosterRef"), "file", "roster.csv");
            multipart.Add(new StringContent("Unexpected field"), "note");
            using var request = new HttpRequestMessage(HttpMethod.Post,
                $"/api/v1/core/events/{activity.Id:D}/presentations/import-preview");
            request.Content = multipart;
            request.Headers.Add(SecurityOptions.CsrfHeaderName, await ReadCsrfAsync(host.Client));

            using var response = await host.Client.SendAsync(request);
            Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
            using var payload = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
            Assert.Equal("ValidationFailed", payload.RootElement.GetProperty("error").GetProperty("code").GetString());
        });

    private static async Task<JsonElement> PreviewAsync(HttpClient client, string eventRoute, string csv)
    {
        using var multipart = new MultipartFormDataContent();
        multipart.Add(new StringContent(csv, Encoding.UTF8, "text/csv"), "file", "synthetic-roster.csv");
        using var request = new HttpRequestMessage(HttpMethod.Post, eventRoute + "/presentations/import-preview");
        request.Content = multipart;
        request.Headers.Add(SecurityOptions.CsrfHeaderName, await ReadCsrfAsync(client));
        using var response = await client.SendAsync(request);
        var body = await response.Content.ReadAsStringAsync();
        Assert.True(response.StatusCode == HttpStatusCode.OK, $"Roster preview: {(int)response.StatusCode} {body}");
        using var document = JsonDocument.Parse(body);
        return document.RootElement.GetProperty("data").Clone();
    }

    [PostgreSqlFact]
    public Task WorkbookRosterPreviewAndCommitUseSharedAndInlineText() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            const string core = "/api/v1/core";
            var eventRoute = $"{core}/events/{activity.Id:D}";
            await host.LoginAsync();
            using (var denied = await PreviewWorkbookAsync(host.Client, eventRoute, Guid.NewGuid(), host.Actor.Id))
                Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);

            await GrantOperatorAsync(database, host, project);
            var presentation = await CreatePresentationAsync(host.Client, eventRoute, activity, "Synthetic workbook roster target");
            var presentationId = presentation.GetProperty("presentation").GetProperty("id").GetGuid();
            var participants = $"{core}/presentations/{presentationId:D}/participants";
            using (var unsupported = await PreviewWorkbookAsync(host.Client, eventRoute, presentationId, host.Actor.Id, useNumericCell: true))
            {
                Assert.Equal(HttpStatusCode.BadRequest, unsupported.StatusCode);
                using var error = JsonDocument.Parse(await unsupported.Content.ReadAsStringAsync());
                Assert.Equal("ValidationFailed", error.RootElement.GetProperty("error").GetProperty("code").GetString());
            }

            using var response = await PreviewWorkbookAsync(host.Client, eventRoute, presentationId, host.Actor.Id);
            var body = await response.Content.ReadAsStringAsync();
            Assert.True(response.StatusCode == HttpStatusCode.OK, $"Workbook preview: {(int)response.StatusCode} {body}");
            using var document = JsonDocument.Parse(body);
            var preview = document.RootElement.GetProperty("data");
            Assert.Empty(preview.GetProperty("diagnostics").EnumerateArray());
            var proposed = Assert.Single(preview.GetProperty("proposedAssignments").EnumerateArray());
            Assert.Equal(4, proposed.GetProperty("row").GetInt32());
            Assert.Equal(presentationId, proposed.GetProperty("presentationId").GetGuid());
            Assert.Equal("reviewer", proposed.GetProperty("role").GetString());
            Assert.Equal(host.Actor.Id, proposed.GetProperty("personRef").GetGuid());
            Assert.Empty((await GetAsync(host.Client, participants)).GetProperty("assignments").EnumerateArray());

            var receipt = await WriteAsync(host.Client, HttpMethod.Post, eventRoute + "/presentations/import-commit", new
            {
                previewRef = preview.GetProperty("previewRef").GetString(),
                confirmedAssignments = new[]
                {
                    new AqRosterConfirmation(4, new AqParticipantAssignment("reviewer", host.Actor.Id), PendingPresenter: null)
                },
                expectedSourceVersions = preview.GetProperty("expectedSourceVersions")
            }, idempotencyKey: "synthetic-workbook-roster");
            Assert.Equal(1, receipt.GetProperty("assignmentsApplied").GetInt32());
            var saved = Assert.Single((await GetAsync(host.Client, participants)).GetProperty("assignments").EnumerateArray());
            Assert.Equal(host.Actor.Id, saved.GetProperty("personRef").GetGuid());
        });

    private static async Task<HttpResponseMessage> PreviewWorkbookAsync(
        HttpClient client, string eventRoute, Guid presentationId, Guid personRef, bool useNumericCell = false)
    {
        using var multipart = new MultipartFormDataContent();
        var file = new ByteArrayContent(CreateRosterWorkbook(presentationId, personRef, useNumericCell));
        file.Headers.ContentType = new MediaTypeHeaderValue("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
        multipart.Add(file, "file", "synthetic-roster.xlsx");
        using var request = new HttpRequestMessage(HttpMethod.Post, eventRoute + "/presentations/import-preview");
        request.Content = multipart;
        request.Headers.Add(SecurityOptions.CsrfHeaderName, await ReadCsrfAsync(client));
        return await client.SendAsync(request);
    }

    private static byte[] CreateRosterWorkbook(Guid presentationId, Guid personRef, bool useNumericCell)
    {
        const string spreadsheet = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
        const string officeRelationships = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
        const string packageRelationships = "http://schemas.openxmlformats.org/package/2006/relationships";
        using var output = new MemoryStream();
        using (var workbook = new ZipArchive(output, ZipArchiveMode.Create, leaveOpen: true))
        {
            Part("[Content_Types].xml", """
                <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
                  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
                  <Default Extension="xml" ContentType="application/xml"/>
                  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
                  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
                  <Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>
                </Types>
                """);
            Part("_rels/.rels", $"""
                <Relationships xmlns="{packageRelationships}"><Relationship Id="rId1" Type="{officeRelationships}/officeDocument" Target="xl/workbook.xml"/></Relationships>
                """);
            Part("xl/workbook.xml", $"""
                <workbook xmlns="{spreadsheet}" xmlns:r="{officeRelationships}"><sheets><sheet name="Roster" sheetId="1" r:id="rId1"/></sheets></workbook>
                """);
            Part("xl/_rels/workbook.xml.rels", $"""
                <Relationships xmlns="{packageRelationships}">
                  <Relationship Id="rId1" Type="{officeRelationships}/worksheet" Target="/xl/worksheets/sheet1.xml"/>
                  <Relationship Id="rId2" Type="{officeRelationships}/sharedStrings" Target="sharedStrings.xml"/>
                </Relationships>
                """);
            Part("xl/sharedStrings.xml", $"""
                <sst xmlns="{spreadsheet}"><si><t>reviewer</t></si><si><t>{personRef:D}</t></si></sst>
                """);
            var presentation = useNumericCell ? "<c r=\"A4\"><v>42</v></c>"
                : $"<c r=\"A4\" t=\"inlineStr\"><is><t>{presentationId:D}</t></is></c>";
            Part("xl/worksheets/sheet1.xml", $"""
                <worksheet xmlns="{spreadsheet}"><sheetData>
                  <row r="1">
                    <c r="A1" t="inlineStr"><is><t>presentationId</t></is></c><c r="B1" t="inlineStr"><is><t>role</t></is></c>
                    <c r="C1" t="inlineStr"><is><t>personRef</t></is></c><c r="D1" t="inlineStr"><is><t>pendingRosterRef</t></is></c>
                  </row>
                  <row r="4">{presentation}<c r="B4" t="s"><v>0</v></c><c r="C4" t="s"><v>1</v></c></row>
                </sheetData></worksheet>
                """);

            void Part(string name, string value)
            {
                using var writer = new StreamWriter(workbook.CreateEntry(name).Open());
                writer.Write(value);
            }
        }
        return output.ToArray();
    }

    private static async Task AssertProgramHistoryIsolationAsync(string database, AdmissionHost host,
        HttpClient guest, Project project, Guid eventId, string historyRoute)
    {
        const string generation = "aq.distribution.qr.generate";
        const string syntheticPrivateValue = "synthetic private audit metadata";
        await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
        var otherTenant = new Tenant { Name = "Other synthetic tenant", Slug = "other-aq-history", DisplayName = "Other synthetic tenant" };
        db.Tenants.Add(otherTenant);
        await db.SaveChangesAsync();
        AuditLog HistoryRow(Guid tenantId, Guid? workspaceId, Guid? projectId, string action, string type, Guid id) => new()
        {
            TenantId = tenantId, WorkspaceId = workspaceId, ProjectId = projectId, GroupId = project.GroupId,
            Action = action, EntityType = type, EntityId = id, CreatedAt = DateTimeOffset.UtcNow,
            Summary = syntheticPrivateValue,
            MetadataJson = JsonSerializer.Serialize(new { format = syntheticPrivateValue, destination = syntheticPrivateValue })
        };
        const string eventType = nameof(ActivityEvent);
        var firstReference = Guid.NewGuid();
        var secondReference = Guid.NewGuid();
        var mixedHistory = HistoryRow(project.TenantId, project.WorkspaceId, project.Id, generation, eventType, eventId);
        mixedHistory.MetadataJson = JsonSerializer.Serialize(new
        {
            format = "preview",
            codeGenerationRefs = new object?[]
            {
                firstReference, Guid.Empty, 123, "invalid-reference", secondReference, null, firstReference
            }
        });
        db.AuditLogs.AddRange(
            mixedHistory,
            HistoryRow(project.TenantId, project.WorkspaceId, project.Id, generation, eventType, eventId),
            HistoryRow(otherTenant.Id, project.WorkspaceId, project.Id, generation, eventType, eventId),
            HistoryRow(project.TenantId, null, project.Id, generation, eventType, eventId),
            HistoryRow(project.TenantId, project.WorkspaceId, null, generation, eventType, eventId),
            HistoryRow(project.TenantId, project.WorkspaceId, project.Id, "unrelated.audit.action", eventType, eventId),
            HistoryRow(project.TenantId, project.WorkspaceId, project.Id, generation, nameof(SurveyTarget), eventId),
            HistoryRow(project.TenantId, project.WorkspaceId, project.Id, generation, eventType, Guid.NewGuid()));
        await db.SaveChangesAsync();

        using (var unauthorized = await guest.GetAsync(historyRoute))
            Assert.Equal(HttpStatusCode.Unauthorized, unauthorized.StatusCode);
        string? cursor = null;
        var formats = new List<string?>();
        var mixedReferences = new List<Guid[]>();
        for (var pageNo = 0; pageNo < 4; pageNo++)
        {
            var page = await GetAsync(host.Client, historyRoute + "?pageSize=2" +
                (cursor is null ? string.Empty : "&cursor=" + Uri.EscapeDataString(cursor)));
            Assert.DoesNotContain(syntheticPrivateValue, page.GetRawText(), StringComparison.Ordinal);
            foreach (var row in page.GetProperty("items").EnumerateArray())
            {
                Assert.Equal(["actorRef", "codeGenerationRefs", "format", "generatedAtUtc", "outcome"],
                    row.EnumerateObject().Select(field => field.Name).Order());
                Assert.Equal("generated", row.GetProperty("outcome").GetString());
                formats.Add(row.GetProperty("format").GetString());
                var references = row.GetProperty("codeGenerationRefs");
                if (references.GetArrayLength() > 1)
                    mixedReferences.Add(references.EnumerateArray().Select(reference => reference.GetGuid()).ToArray());
                if (row.GetProperty("format").ValueKind == JsonValueKind.Null)
                {
                    Assert.Equal(JsonValueKind.Null, row.GetProperty("actorRef").ValueKind);
                    Assert.Empty(row.GetProperty("codeGenerationRefs").EnumerateArray());
                }
            }
            cursor = page.TryGetProperty("nextCursor", out var next) ? next.GetString() : null;
        }
        Assert.Equal([null, "pdf", "pdf", "png", "preview", "preview", "svg"], formats.Order());
        Assert.Equal([firstReference, secondReference, firstReference], Assert.Single(mixedReferences));
        Assert.Null(cursor);

        var grant = await db.Set<CapabilityGrant>().SingleAsync(row => row.SubjectUserId == host.Actor.Id &&
            row.ScopeId == project.WorkspaceId && row.CapabilityKey == "survey.manage");
        grant.RevokedAt = DateTimeOffset.UtcNow;
        await db.SaveChangesAsync();
        using var denied = await host.Client.GetAsync(historyRoute);
        Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
    }

    internal static async Task GrantOperatorAsync(string database, AdmissionHost host, Project project)
    {
        await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
        foreach (var capability in new[] { "survey.manage", "survey.questions.edit", "presentation.assign", "survey.retention.manage" })
        {
            db.Set<CapabilityGrant>().Add(new CapabilityGrant
            {
                TenantId = project.TenantId,
                SubjectUserId = host.Actor.Id,
                GrantedByUserId = host.Actor.Id,
                CapabilityKey = capability,
                ScopeType = CapabilityScopeType.Workspace,
                ScopeId = project.WorkspaceId,
                GrantedAt = DateTimeOffset.UtcNow.AddMinutes(-1)
            });
        }

        await db.SaveChangesAsync();
    }

    private static Task<JsonElement> CreatePresentationAsync(HttpClient client, string eventRoute, ActivityEvent activity, string title) =>
        WriteAsync(client, HttpMethod.Post, eventRoute + "/presentations", new
        {
            schedule = new AqPresentationSchedule(title, activity.StartsAt, activity.EndsAt, Venue: null)
        }, HttpStatusCode.Created);

    private static async Task AssertProtectedDesignCandidateAsync(
        string database, AdmissionHost host, Project project, Guid targetId, Guid projectFormId)
    {
        var png = Convert.FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAFElEQVR4nGNkYGhgwAaYsIoOWgkAaYgAkK2VydMAAAAASUVORK5CYII=");
        var file = new FileObject
        {
            TenantId = project.TenantId,
            WorkspaceId = project.WorkspaceId,
            UploadedByUserId = host.Actor.Id,
            OriginalFileName = "synthetic-logo.png",
            StorageKey = $"synthetic/{Guid.NewGuid():N}/logo.png",
            ContentType = "image/png",
            SizeBytes = png.Length,
            Classification = DataClassification.Private,
        };
        await using var scope = host.Services.CreateAsyncScope();
        var storage = scope.ServiceProvider.GetRequiredService<IFileStorageService>();
        await using var content = new MemoryStream(png, writable: false);
        Assert.True((await storage.SaveAsync(file.StorageKey, content, file.ContentType)).IsSuccess);
        await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
        var attachment = new Attachment
        {
            TenantId = project.TenantId,
            WorkspaceId = project.WorkspaceId,
            FileObject = file,
            FileObjectId = file.Id,
            OwnerType = AttachmentOwnerType.Workspace,
            OwnerId = project.WorkspaceId,
            OwnerUserId = host.Actor.Id,
            UploadedByUserId = host.Actor.Id,
            FileName = file.OriginalFileName,
            StoredFileName = file.Id.ToString("N"),
            FilePath = file.StorageKey,
            StorageKey = file.StorageKey,
            StorageProvider = "Configured",
            ContentType = file.ContentType,
            Extension = ".png",
            SizeBytes = file.SizeBytes,
            ScanStatus = FileScanStatus.Clean,
        };
        db.Attachments.Add(attachment);
        await db.SaveChangesAsync();

        var asset = $"/design-image-candidates/{file.Id:D}/versions/";
        var targetPath = $"/api/v1/core/survey-targets/{targetId:D}";
        using var guest = AqPostgreSqlScenario.CreateGuestClient(host);
        await AssertCandidateAsync(host.Client, guest, targetPath + asset, file.Id, png);

        var workspaceMember = await db.WorkspaceMembers.SingleAsync(row =>
            row.WorkspaceId == project.WorkspaceId && row.UserId == host.Actor.Id);
        var originalRole = workspaceMember.Role;
        workspaceMember.Role = WorkspaceRole.Admin;
        await db.SaveChangesAsync();
        var workspaceForm = await WriteAsync(host.Client, HttpMethod.Post, "/api/v1/core/forms", new
        {
            owner = new AqFormOwnerRequest("workspace", project.WorkspaceId),
            purpose = "survey",
            title = "Synthetic Workspace appearance",
        }, HttpStatusCode.Created);
        var workspaceFormId = workspaceForm.GetProperty("id").GetGuid();
        var workspaceFormPath = $"/api/v1/core/forms/{workspaceFormId:D}";
        await AssertCandidateAsync(host.Client, guest, workspaceFormPath + asset, file.Id, png);
        using var wrongScope = await host.Client.GetAsync($"/api/v1/core/forms/{projectFormId:D}" + asset + file.Id.ToString("D"));
        Assert.Equal(HttpStatusCode.NotFound, wrongScope.StatusCode);

        using var upload = new MultipartFormDataContent();
        upload.Add(new StringContent("Workspace"), "OwnerType");
        upload.Add(new StringContent(project.WorkspaceId.ToString("D")), "OwnerId");
        using var imageBytes = new ByteArrayContent(png);
        imageBytes.Headers.ContentType = new MediaTypeHeaderValue("image/png");
        upload.Add(imageBytes, "File", "workspace-header.png");
        using var uploadRequest = new HttpRequestMessage(HttpMethod.Post, "/api/files");
        uploadRequest.Content = upload;
        uploadRequest.Headers.Add(SecurityOptions.CsrfHeaderName, await ReadCsrfAsync(host.Client));
        using var uploadResponse = await host.Client.SendAsync(uploadRequest);
        var uploadBody = await uploadResponse.Content.ReadAsStringAsync();
        Assert.True(uploadResponse.IsSuccessStatusCode, uploadBody);
        using var uploadReceipt = JsonDocument.Parse(uploadBody);
        var uploadedFile = uploadReceipt.RootElement.GetProperty("fileObjectId").GetGuid();
        Assert.Equal(project.WorkspaceId, uploadReceipt.RootElement.GetProperty("ownerId").GetGuid());
        Assert.Equal(png.Length, uploadReceipt.RootElement.GetProperty("fileSize").GetInt64());
        Assert.Equal(FileScanStatus.Skipped, (await db.Attachments.AsNoTracking()
            .SingleAsync(item => item.FileObjectId == uploadedFile)).ScanStatus);
        using var uploadedPreview = await host.Client.GetAsync(
            $"{workspaceFormPath}/design-image-candidates/{uploadedFile:D}/versions/{uploadedFile:D}");
        Assert.Equal(HttpStatusCode.OK, uploadedPreview.StatusCode);
        Assert.Equal(png, await uploadedPreview.Content.ReadAsByteArrayAsync());

        var draftPath = workspaceFormPath + "/question-draft";
        var digest = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(png)).ToLowerInvariant();
        var crop = new AqDraftHeaderCrop(.1m, .2m, .7m, .6m);
        var selection = new AqDraftHeaderSelection(file.Id, file.Id, false, "Workspace crest", crop, "end");
        var request = new AqReplaceQuestionDraftRequest(0, [], Header: new AqDraftHeaderChange(selection, digest));
        using (var changed = await SendAsync(host.Client, HttpMethod.Put, draftPath,
                   request with { Header = new AqDraftHeaderChange(selection, new string('a', 64)) }))
            Assert.Equal(HttpStatusCode.BadRequest, changed.StatusCode);
        var saved = await WriteAsync(host.Client, HttpMethod.Put, draftPath, request);
        var revision = saved.GetProperty("revision").GetInt64();
        var reloaded = await GetAsync(host.Client, draftPath);
        var persisted = reloaded.GetProperty("header");
        Assert.Equal(digest, persisted.GetProperty("contentSha256").GetString());
        Assert.Equal(file.Id, persisted.GetProperty("selection").GetProperty("versionId").GetGuid());
        Assert.Equal("end", persisted.GetProperty("selection").GetProperty("placement").GetString());
        Assert.Equal("Workspace crest", persisted.GetProperty("selection").GetProperty("alternativeText").GetString());
        Assert.Equal(.7m, persisted.GetProperty("selection").GetProperty("crop").GetProperty("width").GetDecimal());
        using (var stale = await SendAsync(host.Client, HttpMethod.Put, draftPath, request))
            Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);
        await WriteAsync(host.Client, HttpMethod.Put, draftPath,
            request with { ExpectedVersionNo = revision, Header = new AqDraftHeaderChange(null) });
        Assert.False((await GetAsync(host.Client, draftPath)).TryGetProperty("header", out _));

        file.Status = FileObjectStatus.Quarantined;
        await db.SaveChangesAsync();
        foreach (var ownerPath in new[] { targetPath, workspaceFormPath })
        {
            using var quarantined = await host.Client.GetAsync(ownerPath + asset + file.Id.ToString("D"));
            Assert.Equal(HttpStatusCode.NotFound, quarantined.StatusCode);
        }

        file.Status = FileObjectStatus.Active;
        workspaceMember.Role = originalRole;
        await db.SaveChangesAsync();
        using var revoked = await host.Client.GetAsync(workspaceFormPath + asset + file.Id.ToString("D"));
        Assert.Equal(HttpStatusCode.NotFound, revoked.StatusCode);
        file.Status = FileObjectStatus.Quarantined;
        await db.SaveChangesAsync();

        static async Task AssertCandidateAsync(HttpClient editor, HttpClient guest, string candidatePath, Guid versionId, byte[] png)
        {
            using var preview = await editor.GetAsync(candidatePath + versionId.ToString("D"));
            Assert.Equal(HttpStatusCode.OK, preview.StatusCode);
            Assert.True(preview.Headers.CacheControl?.NoStore is true);
            Assert.Equal("image/png", preview.Content.Headers.ContentType?.MediaType);
            Assert.Equal("attachment", preview.Content.Headers.ContentDisposition?.DispositionType);
            Assert.Equal(png, await preview.Content.ReadAsByteArrayAsync());

            using var missing = await editor.GetAsync(candidatePath + Guid.NewGuid().ToString("D"));
            Assert.Equal(HttpStatusCode.NotFound, missing.StatusCode);
            using var guestDenied = await guest.GetAsync(candidatePath + versionId.ToString("D"));
            Assert.Equal(HttpStatusCode.Unauthorized, guestDenied.StatusCode);
        }
    }

    private static async Task<byte[]> AssertTargetQrAsync(HttpClient client, string path, string mediaType, string fileName)
    {
        using var response = await client.GetAsync(path);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.True(response.Headers.CacheControl?.NoStore is true);
        Assert.Equal(mediaType, response.Content.Headers.ContentType?.MediaType);
        Assert.Equal(fileName, response.Content.Headers.ContentDisposition?.FileNameStar);
        return await response.Content.ReadAsByteArrayAsync();
    }

    private static async Task<JsonElement> GetAsync(HttpClient client, string path)
    {
        using var response = await client.GetAsync(path);
        var body = await response.Content.ReadAsStringAsync();
        Assert.True(response.StatusCode == HttpStatusCode.OK, $"{path}: {(int)response.StatusCode} {body}");
        using var result = JsonDocument.Parse(body);
        return result.RootElement.GetProperty("data").Clone();
    }

    private static async Task<JsonElement> WriteAsync<T>(
        HttpClient client, HttpMethod method, string path, T payload, HttpStatusCode expected = HttpStatusCode.OK,
        string? idempotencyKey = null)
    {
        using var response = await SendAsync(client, method, path, payload, idempotencyKey);
        var body = await response.Content.ReadAsStringAsync();
        Assert.True(response.StatusCode == expected, $"{path}: {(int)response.StatusCode} {body}");
        using var result = JsonDocument.Parse(body);
        return result.RootElement.GetProperty("data").Clone();
    }

    private static async Task<HttpResponseMessage> SendAsync<T>(
        HttpClient client, HttpMethod method, string path, T payload, string? idempotencyKey = null)
    {
        using var request = new HttpRequestMessage(method, path);
        request.Content = JsonContent.Create(payload);
        request.Headers.Add(SecurityOptions.CsrfHeaderName, await ReadCsrfAsync(client));
        if (idempotencyKey is not null)
            request.Headers.Add("Idempotency-Key", idempotencyKey);
        return await client.SendAsync(request);
    }

    private static async Task<string> ReadCsrfAsync(HttpClient client)
    {
        using var csrf = await client.GetAsync("/api/security/csrf-token");
        csrf.EnsureSuccessStatusCode();
        using var csrfJson = JsonDocument.Parse(await csrf.Content.ReadAsStringAsync());
        return csrfJson.RootElement.GetProperty("token").GetString()!;
    }
}
