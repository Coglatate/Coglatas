using System.IO.Compression;
using System.Net;
using System.Text;
using System.Text.Json;
using System.Xml.Linq;
using Coglatas.Application.Forms.PublicSurveys;
using Coglatas.Application.Forms.SurveyManagement;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Tests.PostgreSql;
using Coglatas.Web.Configuration;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Tests.Aq;

public sealed partial class AqOperatorHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task BasicPublishedSurveyRoundTripsThroughResultsAndLegacyExports() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            const string core = "/api/v1/core";
            var eventRoute = $"{core}/events/{activity.Id:D}";
            var settingsRoute = eventRoute + "/feedback-settings";
            await GrantOperatorAsync(database, host, project);
            await using (var grants = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database))
            {
                grants.Set<CapabilityGrant>().Add(new CapabilityGrant
                {
                    TenantId = project.TenantId,
                    SubjectUserId = host.Actor.Id,
                    GrantedByUserId = host.Actor.Id,
                    ScopeType = CapabilityScopeType.Workspace,
                    ScopeId = project.WorkspaceId,
                    CapabilityKey = "feedback.export.aggregate",
                    GrantedAt = DateTimeOffset.UtcNow.AddMinutes(-1)
                });
                await grants.SaveChangesAsync();
            }
            await host.LoginAsync();
            await WriteAsync(host.Client, HttpMethod.Patch, settingsRoute, new
            {
                expectedVersionNo = 1L,
                startAt = activity.StartsAt,
                endAt = activity.EndsAt,
                timeZone = "UTC",
                nameMode = "anonymous"
            });

            var presentation = await CreatePresentationAsync(host.Client, eventRoute, activity, "Synthetic basic journey");
            var presentationId = presentation.GetProperty("presentation").GetProperty("id").GetGuid();
            await WriteAsync(host.Client, HttpMethod.Put, $"{core}/presentations/{presentationId:D}/participants", new
            {
                expectedVersionNo = presentation.GetProperty("versionNo").GetInt64(),
                assignments = new[] { new { role = "presenter", personRef = host.Actor.Id } },
                pendingPresenters = Array.Empty<object>()
            });

            var form = await WriteAsync(host.Client, HttpMethod.Post, core + "/forms",
                new AqCreateFormRequest(new("project", project.Id), "survey", "Synthetic basic survey", null),
                HttpStatusCode.Created);
            var formId = form.GetProperty("id").GetGuid();
            var formRoute = $"{core}/forms/{formId:D}";
            var rating = new AqFormField("rating", "Rating", "number", true, null, null);
            var draft = await WriteAsync(host.Client, HttpMethod.Put, formRoute + "/question-draft",
                new AqReplaceQuestionDraftRequest(0, [rating]));
            var draftRevision = draft.GetProperty("revision").GetInt64();
            var reopened = await GetAsync(host.Client, formRoute + "/question-draft");
            Assert.Equal(draftRevision, reopened.GetProperty("revision").GetInt64());
            Assert.Equal("rating", Assert.Single(reopened.GetProperty("questions").EnumerateArray())
                .GetProperty("field").GetProperty("fieldKey").GetString());
            var common = await WriteAsync(host.Client, HttpMethod.Post, formRoute + "/versions",
                new AqPublishQuestionVersionRequest(form.GetProperty("versionNo").GetInt64(),
                    "publish", null, null, null, ExpectedDraftRevision: draftRevision), HttpStatusCode.Created);

            var campaign = await WriteAsync(host.Client, HttpMethod.Post, eventRoute + "/survey-campaigns",
                new { formDefinitionId = formId, policyRef = activity.Id }, HttpStatusCode.Created);
            var campaignRoute = $"{core}/survey-campaigns/{campaign.GetProperty("id").GetGuid():D}";
            await WriteAsync(host.Client, HttpMethod.Patch, campaignRoute, new
            {
                expectedVersionNo = campaign.GetProperty("versionNo").GetInt64(),
                enabled = true,
                published = true
            });
            var target = await WriteAsync(host.Client, HttpMethod.Post, campaignRoute + "/targets", new
            {
                presentationId,
                commonVersionId = common.GetProperty("id").GetGuid(),
                settings = new { enabled = true, resultsStopped = false }
            }, HttpStatusCode.Created);
            var targetId = target.GetProperty("id").GetGuid();
            var code = Assert.IsType<string>(target.GetProperty("surveyEntryRef").GetString());
            Assert.NotEmpty(code);
            var share = await GetAsync(host.Client, campaignRoute + $"/qr-share?targetId={targetId:D}");
            Assert.Equal(new Uri(host.Client.BaseAddress!, "/app/aq/surveys/" + code).AbsoluteUri,
                share.GetProperty("surveyUrl").GetString());

            using var guest = AqPostgreSqlScenario.CreateGuestClient(host);
            using var secondGuest = AqPostgreSqlScenario.CreateGuestClient(host);
            var publicRoute = "/api/v1/public/surveys/" + code;
            var publicForm = await GetAsync(guest, publicRoute);
            Assert.Equal("open", publicForm.GetProperty("receptionState").GetString());
            Assert.Equal("anonymous", publicForm.GetProperty("nameMode").GetString());
            var publicField = Assert.Single(publicForm.GetProperty("fields").EnumerateArray());
            Assert.Equal("rating", publicField.GetProperty("fieldKey").GetString());
            Assert.True(publicField.GetProperty("required").GetBoolean());

            var version = Assert.IsType<string>(publicForm.GetProperty("versionRef").GetString());
            var digest = Assert.IsType<string>(publicForm.GetProperty("schemaDigest").GetString());
            AqPublicSubmissionInput RatingSubmission(int score) =>
                new(version, digest, [new AqPublicAnswerInput("rating", JsonSerializer.SerializeToElement(score))], null, false);
            var submissionRoute = publicRoute + "/submissions";
            using (var invalid = await SendAsync(guest, HttpMethod.Post, submissionRoute,
                       RatingSubmission(2) with { Answers = [] }, "basic-invalid"))
                Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
            using (var first = await SendAsync(guest, HttpMethod.Post, submissionRoute, RatingSubmission(2), "basic-first"))
            {
                Assert.Equal(HttpStatusCode.Created, first.StatusCode);
                using var receipt = JsonDocument.Parse(await first.Content.ReadAsStringAsync());
                Assert.True(receipt.RootElement.GetProperty("data").GetProperty("accepted").GetBoolean());
                using var replay = await SendAsync(guest, HttpMethod.Post, submissionRoute, RatingSubmission(2), "basic-first");
                Assert.Equal(HttpStatusCode.Created, replay.StatusCode);
                using var replayReceipt = JsonDocument.Parse(await replay.Content.ReadAsStringAsync());
                Assert.Equal(receipt.RootElement.GetProperty("requestId").GetString(),
                    replayReceipt.RootElement.GetProperty("requestId").GetString());
            }
            using (var changed = await SendAsync(guest, HttpMethod.Post, submissionRoute, RatingSubmission(4), "basic-first"))
                Assert.Equal(HttpStatusCode.Conflict, changed.StatusCode);
            using (var second = await SendAsync(secondGuest, HttpMethod.Post, submissionRoute, RatingSubmission(4), "basic-second"))
                Assert.Equal(HttpStatusCode.Created, second.StatusCode);

            var summaryRoute = $"{core}/presentations/{presentationId:D}/feedback-summary";
            using (var denied = await guest.GetAsync(summaryRoute))
                Assert.Equal(HttpStatusCode.Unauthorized, denied.StatusCode);
            var summary = await GetAsync(host.Client, summaryRoute);
            Assert.Equal(2L, summary.GetProperty("responses").GetInt64());
            var question = Assert.Single(summary.GetProperty("questions").EnumerateArray());
            Assert.Equal("rating", question.GetProperty("fieldKey").GetString());
            var statistics = question.GetProperty("statistics");
            Assert.Equal("3", statistics.GetProperty("mean").GetString());
            Assert.Equal("3", statistics.GetProperty("median").GetString());

            var queued = await WriteAsync(host.Client, HttpMethod.Post,
                $"{core}/presentations/{presentationId:D}/feedback-export", new
                {
                    mode = "aggregate",
                    versionRef = version,
                    columns = new[] { "questionKey", "questionLabel", "responseCount", "eligibleDenominator", "numericMean" }
                }, HttpStatusCode.Accepted, "basic-legacy-export");
            Assert.Equal("queued", queued.GetProperty("state").GetString());
            var statusRoute = $"{core}/presentation-feedback-exports/{queued.GetProperty("exportRequestId").GetGuid():D}";
            Assert.Equal("ready", (await GetAsync(host.Client, statusRoute)).GetProperty("state").GetString());
            using var grantRequest = new HttpRequestMessage(HttpMethod.Post, statusRoute + "/download-grants");
            grantRequest.Headers.Add(SecurityOptions.CsrfHeaderName, await ReadCsrfAsync(host.Client));
            grantRequest.Headers.Add("Idempotency-Key", "basic-legacy-grant");
            using var granted = await host.Client.SendAsync(grantRequest);
            Assert.Equal(HttpStatusCode.Created, granted.StatusCode);
            using var grant = JsonDocument.Parse(await granted.Content.ReadAsStringAsync());
            var grantId = grant.RootElement.GetProperty("data").GetProperty("grantId").GetGuid();
            var delivery = statusRoute + $"/download-grants/{grantId:D}/content";
            var formats = new[]
            {
                (Format: "csv", MediaType: "text/csv"),
                (Format: "json", MediaType: "application/json"),
                (Format: "xlsx", MediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
                (Format: "pdf", MediaType: "application/pdf")
            };
            foreach (var (format, mediaType) in formats)
            {
                using var result = await host.Client.GetAsync(delivery + "?format=" + format);
                Assert.Equal(HttpStatusCode.OK, result.StatusCode);
                Assert.Equal(mediaType, result.Content.Headers.ContentType?.MediaType);
                Assert.True(result.Headers.CacheControl?.NoStore is true);
                if (format == "csv")
                    Assert.Contains("\"rating\",\"Rating\",\"2\",\"2\"", await result.Content.ReadAsStringAsync(), StringComparison.Ordinal);
                else if (format == "json")
                {
                    using var output = JsonDocument.Parse(await result.Content.ReadAsStringAsync());
                    var row = Assert.Single(output.RootElement.GetProperty("rows").EnumerateArray());
                    Assert.Equal("rating", row.GetProperty("questionKey").GetString());
                    Assert.Equal(2, row.GetProperty("responseCount").GetInt32());
                    Assert.Equal(statistics.GetProperty("mean").GetString(), row.GetProperty("numericMean").GetRawText());
                }
                else if (format == "xlsx")
                {
                    using var bytes = new MemoryStream(await result.Content.ReadAsByteArrayAsync());
                    await using var workbook = new ZipArchive(bytes);
                    await using var sheet = await workbook.GetEntry("xl/worksheets/sheet1.xml")!.OpenAsync(CancellationToken.None);
                    XNamespace x = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
                    var cells = (await XDocument.LoadAsync(sheet, LoadOptions.None, CancellationToken.None)).Descendants(x + "c").ToDictionary(cell => cell.Attribute("r")!.Value);
                    Assert.Equal("2", cells["C2"].Element(x + "v")?.Value);
                    Assert.Equal("3", cells["E2"].Element(x + "v")?.Value);
                }
                else
                    Assert.StartsWith("%PDF-1.4", Encoding.ASCII.GetString(await result.Content.ReadAsByteArrayAsync()), StringComparison.Ordinal);
            }

            var currentSettings = await GetAsync(host.Client, settingsRoute);
            var stopped = await WriteAsync(host.Client, HttpMethod.Patch, settingsRoute, new
            {
                expectedVersionNo = currentSettings.GetProperty("versionNo").GetInt64(),
                receptionStopped = true
            });
            using (var blocked = await SendAsync(secondGuest, HttpMethod.Post, submissionRoute, RatingSubmission(5), "basic-after-stop"))
                Assert.Equal(HttpStatusCode.Conflict, blocked.StatusCode);
            Assert.Equal(2L, (await GetAsync(host.Client, summaryRoute)).GetProperty("responses").GetInt64());
            await WriteAsync(host.Client, HttpMethod.Patch, settingsRoute, new
            {
                expectedVersionNo = stopped.GetProperty("versionNo").GetInt64(),
                resultsStopped = true
            });
            using (var denied = await host.Client.GetAsync(summaryRoute))
                Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
            foreach (var (format, _) in formats)
            {
                using var denied = await host.Client.GetAsync(delivery + "?format=" + format);
                Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
            }

            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var submissions = await db.Set<FormSubmission>().AsNoTracking()
                .Where(row => row.SurveyTargetId == targetId).ToArrayAsync();
            Assert.Equal(2, submissions.Length);
            Assert.All(submissions, row => Assert.Null(row.RespondentUserId));
            var submissionIds = submissions.Select(row => row.Id).ToArray();
            Assert.Equal(2, await db.Set<FormSubmissionValue>().CountAsync(row => Enumerable.Contains(submissionIds, row.FormSubmissionId)));
            Assert.Equal(2, await db.Set<SubmissionIdempotency>().CountAsync(row => row.SurveyTargetId == targetId));
            Assert.Equal(2, await db.AuditLogs.CountAsync(row => row.EntityId.HasValue &&
                Enumerable.Contains(submissionIds, row.EntityId.Value) && row.Action == "AqPublicSurveySubmitted"));
            var persistedTarget = await db.Set<SurveyTarget>().AsNoTracking().SingleAsync(row => row.Id == targetId);
            Assert.Equal(2L, persistedTarget.AcceptedResponseCount);
        });
}
