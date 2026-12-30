using System.Net;
using System.Text.Json;
using Coglatas.Application.Forms.PublicSurveys;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;
using AdmissionHost = Coglatas.Tests.PostgreSql.ConversationAdmissionHostedHttpTests.AdmissionHost;

namespace Coglatas.Tests.Aq;

public sealed partial class AqPublicSurveyHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task ReviewedEventPublicationEnforcesThePinnedPathAndPreservesLinearReceipts() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            const string followUp = "follow-up";
            const decimal threshold = 0.1000000000000000000000000001m;
            var fixture = await SeedAsync(database, host, project, activity, presenterFeedbackFixture: true,
                additionalQuestion: new SurveyField(followUp, "Synthetic required follow-up", SurveyFieldType.Boolean, true, []));
            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var original = await db.Set<PublishedSurveySchema>().AsNoTracking().SingleAsync(row => row.Id == fixture.SchemaId);
            using var guest = AqPostgreSqlScenario.CreateGuestClient(host);
            var supplement = new AqPublicAnswerInput(followUp, JsonSerializer.SerializeToElement(true));
            var linear = Payload(fixture) with { Answers = [.. Payload(fixture).Answers, supplement] };
            using var originalSubmission = await SubmitAsync(guest, fixture.TargetCode, "historical-linear", linear);
            var originalReceipt = await ReadMinimalReceiptAsync(originalSubmission);

            await host.LoginAsync();
            await AqOperatorHostedPostgreSqlTests.GrantOperatorAsync(database, host, project);
            var formRoute = $"/api/v1/core/forms/{original.FormDefinitionId:D}";
            var targetRoute = $"/api/v1/core/survey-targets/{fixture.TargetId:D}";
            const string branchRules = """
                [{"fieldKey":"score","transitions":[
                  {"condition":{"kind":"all","children":[
                    {"kind":"comparison","fieldKey":"score","comparison":"atLeast","operand":{"decimal":"0.1000000000000000000000000001"}},
                    {"kind":"any","children":[
                      {"kind":"comparison","fieldKey":"comment","comparison":"equal","operand":"Synthetic audience answer"},
                      {"kind":"comparison","fieldKey":"comment","comparison":"equal","operand":"Other approved answer"}
                    ]}
                  ]},"destination":{"kind":"complete"}}
                ]}]
                """;
            using var rules = JsonDocument.Parse(branchRules);

            var definition = await db.Set<FormDefinition>().SingleAsync(row => row.Id == original.FormDefinitionId);
            definition.AdvancePublicationVersion(definition.VersionNo);
            await db.SaveChangesAsync();
            var formVersionNo = definition.VersionNo;
            using var saveDraft = new HttpRequestMessage(HttpMethod.Put, formRoute + "/question-draft");
            saveDraft.Content = JsonContent.Create(new
            {
                expectedVersionNo = 0,
                fields = new[]
                {
                    new { fieldKey = FieldKey, label = "Comment", type = "text", required = true },
                    new { fieldKey = "score", label = "Score", type = "number", required = false },
                },
                branch = new { rules = rules.RootElement },
            });
            using var savedResponse = await SendAsync(host.Client, saveDraft, includeCsrf: true);
            var saved = await ReadBranchCommandDataAsync(savedResponse);
            var revision = saved.GetProperty("revision").GetInt64();
            var frozen = await PostBranchCommandAsync(formRoute + "/branch-review-snapshots", new { expectedDraftRevision = revision });
            var snapshotId = frozen.GetProperty("id").GetGuid();
            var snapshotDigest = frozen.GetProperty("digest").GetString();
            var graph = await PostBranchCommandAsync(formRoute + $"/versions/{original.FormVersionId:D}/branch-graphs",
                new { expectedFormVersionNo = formVersionNo, expectedDraftRevision = revision, snapshotId, snapshotDigest });
            var graphId = graph.GetProperty("id").GetGuid();
            using var composition = await GetDataAsync(host.Client, targetRoute + "/branch-review-composition");
            var binding = composition.RootElement.GetProperty("data");
            var preview = await PostBranchCommandAsync(targetRoute + "/branch-review-composition",
                new { binding, graphVersionId = graphId, snapshotDigest });
            var candidateSchemaDigest = preview.GetProperty("candidateSchemaDigest").GetString();
            var publishRequest = new { binding, branchGraphVersionId = graphId, snapshotDigest, candidateSchemaDigest,
                confirmPublicPublication = true };
            using (var denied = await AdmissionHost.PostAsync(guest, targetRoute + "/branch-publication", publishRequest))
                Assert.Equal(HttpStatusCode.Unauthorized, denied.StatusCode);
            var publication = await PostBranchCommandAsync(targetRoute + "/branch-publication", publishRequest);
            var branchSchemaId = publication.GetProperty("id").GetGuid();

            using var publicForm = await GetDataAsync(guest, SurveyRoute + fixture.TargetCode + "?attemptProtocol=1");
            var data = publicForm.RootElement.GetProperty("data");
            Assert.Equal(candidateSchemaDigest, data.GetProperty("schemaDigest").GetString());
            Assert.False(data.TryGetProperty("attempt", out _));
            var questions = data.GetProperty("branchSnapshot").GetProperty("questions");
            string[] expectedPublishedQuestionKeys = [FieldKey, "score", followUp];
            Assert.Equal(expectedPublishedQuestionKeys,
                questions.EnumerateArray().Select(field => field.GetProperty("fieldKey").GetString()));
            Assert.Equal("0.1000000000000000000000000001", questions[1].GetProperty("transitions")[0]
                .GetProperty("condition").GetProperty("children")[0].GetProperty("operand").GetProperty("decimal").GetString());
            using var program = await GetDataAsync(guest, $"/api/v1/public/events/{fixture.ProgramCode}/presentations");
            Assert.Equal(fixture.TargetCode, Assert.Single(program.RootElement.GetProperty("data")
                .GetProperty("presentations").EnumerateArray()).GetProperty("surveyEntryRef").GetString());

            using (var stale = await SubmitAsync(guest, fixture.TargetCode, "stale-publication", linear))
                await AssertErrorAsync(stale, HttpStatusCode.Conflict, "InvalidStateTransition");
            using (var replay = await SubmitAsync(guest, fixture.TargetCode, "historical-linear", linear))
                Assert.Equal(originalReceipt, await ReadMinimalReceiptAsync(replay));

            var early = linear with
            {
                VersionRef = data.GetProperty("versionRef").GetString()!,
                SchemaDigest = data.GetProperty("schemaDigest").GetString()!,
                Answers = [linear.Answers[0], new AqPublicAnswerInput("score", JsonSerializer.SerializeToElement(threshold))],
            };
            var fallthrough = early with
            {
                Answers = [linear.Answers[0], new AqPublicAnswerInput("score", JsonSerializer.SerializeToElement(0.1m))],
            };
            using (var hiddenAnswer = await SubmitAsync(guest, fixture.TargetCode, "hidden-answer",
                       early with { Answers = [.. early.Answers, supplement] }))
                await AssertErrorAsync(hiddenAnswer, HttpStatusCode.BadRequest, "ValidationFailed");
            using (var missingAnswer = await SubmitAsync(guest, fixture.TargetCode, "missing-applicable", fallthrough))
                await AssertErrorAsync(missingAnswer, HttpStatusCode.BadRequest, "ValidationFailed");
            using (var reached = await SubmitAsync(guest, fixture.TargetCode, "continued-path",
                       fallthrough with { Answers = [.. fallthrough.Answers, supplement] }))
                await ReadMinimalReceiptAsync(reached);
            string branchReceipt;
            using (var completed = await SubmitAsync(guest, fixture.TargetCode, "completed-path", early))
                branchReceipt = await ReadMinimalReceiptAsync(completed);

            var revisedCommonFields = new[]
            {
                new { fieldKey = FieldKey, label = "Revised comment", type = "text", required = true },
                new { fieldKey = "score", label = "Score", type = "number", required = false },
            };
            var noRule = new { rules = (JsonElement?)null };
            using var prepareCommon = new HttpRequestMessage(HttpMethod.Put, formRoute + "/question-draft");
            prepareCommon.Content = JsonContent.Create(new { expectedVersionNo = revision, fields = revisedCommonFields, branch = noRule });
            using var preparedCommonResponse = await SendAsync(host.Client, prepareCommon, includeCsrf: true);
            var preparedCommon = await ReadBranchCommandDataAsync(preparedCommonResponse);
            var revisedDraft = preparedCommon.GetProperty("revision").GetInt64();
            var newCommon = await PostBranchCommandAsync(formRoute + "/versions", new
            {
                expectedVersionNo = formVersionNo, action = "publish", expectedDraftRevision = revisedDraft, changeReason = "Clarify the comment",
                compatibility = revisedCommonFields.Select(field => new { previousFieldKey = field.fieldKey, field.fieldKey }),
            });
            var newCommonId = newCommon.GetProperty("id").GetGuid();
            using var currentDraft = await GetDataAsync(host.Client, formRoute + "/question-draft");
            using var saveNewRules = new HttpRequestMessage(HttpMethod.Put, formRoute + "/question-draft");
            saveNewRules.Content = JsonContent.Create(new
            {
                expectedVersionNo = currentDraft.RootElement.GetProperty("data").GetProperty("revision").GetInt64(),
                fields = revisedCommonFields,
                branch = new { rules = rules.RootElement },
            });
            using var revisedRulesResponse = await SendAsync(host.Client, saveNewRules, includeCsrf: true);
            var revisedRules = await ReadBranchCommandDataAsync(revisedRulesResponse);
            var newDraftRevision = revisedRules.GetProperty("revision").GetInt64();
            var nextFrozen = await PostBranchCommandAsync(formRoute + "/branch-review-snapshots", new { expectedDraftRevision = newDraftRevision });
            var nextSnapshotDigest = nextFrozen.GetProperty("digest").GetString();
            var newGraph = await PostBranchCommandAsync(formRoute + $"/versions/{newCommonId:D}/branch-graphs", new
            {
                expectedFormVersionNo = formVersionNo + 1, expectedDraftRevision = newDraftRevision,
                snapshotId = nextFrozen.GetProperty("id").GetGuid(), snapshotDigest = nextSnapshotDigest,
            });
            var newGraphId = newGraph.GetProperty("id").GetGuid();
            using var beforeRepin = await GetDataAsync(host.Client, targetRoute + "/branch-review-composition");
            var currentBinding = beforeRepin.RootElement.GetProperty("data");
            Assert.True(currentBinding.GetProperty("isPublicBranch").GetBoolean());
            var newSupplemental = await PostBranchCommandAsync(targetRoute + "/question-set-versions", new
            {
                expectedVersionNo = currentBinding.GetProperty("targetVersionNo").GetInt64(), action = "publish", changeReason = "Clarify follow-up",
                fields = new[] { new { fieldKey = followUp, label = "Revised follow-up", type = "boolean", required = true } },
                compatibility = new[] { new { previousFieldKey = followUp, fieldKey = followUp } },
            });
            Assert.Equal("prepared", newSupplemental.GetProperty("state").GetString());
            var newSupplementalId = newSupplemental.GetProperty("id").GetGuid();
            using var versionCatalogue = await GetDataAsync(host.Client, targetRoute + "/question-set-versions");
            Assert.Contains(versionCatalogue.RootElement.GetProperty("data").GetProperty("items").EnumerateArray(),
                item => item.GetProperty("id").GetGuid() == newSupplementalId);
            using (var versionDetail = await GetDataAsync(host.Client, targetRoute + $"/question-set-versions/{newSupplementalId:D}"))
                Assert.Equal(newSupplementalId, versionDetail.RootElement.GetProperty("data").GetProperty("id").GetGuid());
            using (var waitingForReview = await GetDataAsync(guest, SurveyRoute + fixture.TargetCode))
                Assert.Equal(early.VersionRef, waitingForReview.RootElement.GetProperty("data").GetProperty("versionRef").GetString());

            var candidateVersions = new { commonVersionId = newCommonId, supplementalVersionId = newSupplementalId };
            var reviewedReplacement = await PostBranchCommandAsync(targetRoute + "/branch-review-composition", new
            {
                binding = currentBinding, graphVersionId = newGraphId, snapshotDigest = nextSnapshotDigest, candidateVersions,
            });
            Assert.Equal(candidateVersions.commonVersionId, reviewedReplacement.GetProperty("candidateVersions").GetProperty("commonVersionId").GetGuid());
            var confirmReplacement = new
            {
                binding = currentBinding, branchGraphVersionId = newGraphId, snapshotDigest = nextSnapshotDigest,
                candidateSchemaDigest = reviewedReplacement.GetProperty("candidateSchemaDigest").GetString(), candidateVersions,
                confirmPublicPublication = true,
            };
            using (var unreviewed = await host.PostAsync(targetRoute + "/branch-publication", confirmReplacement with
                   { candidateSchemaDigest = candidateSchemaDigest }))
                await AssertErrorAsync(unreviewed, HttpStatusCode.Conflict, "InvalidStateTransition");
            var replacement = await PostBranchCommandAsync(targetRoute + "/branch-publication", confirmReplacement);
            var newSchemaId = replacement.GetProperty("id").GetGuid();
            using (var replayedRepin = await host.PostAsync(targetRoute + "/branch-publication", confirmReplacement))
                await AssertErrorAsync(replayedRepin, HttpStatusCode.Conflict, "RowVersionConflict");
            using (var historicalReplay = await SubmitAsync(guest, fixture.TargetCode, "completed-path", early))
                Assert.Equal(branchReceipt, await ReadMinimalReceiptAsync(historicalReplay));
            using (var staleBranch = await SubmitAsync(guest, fixture.TargetCode, "stale-branch", early))
                await AssertErrorAsync(staleBranch, HttpStatusCode.Conflict, "InvalidStateTransition");
            using var repinnedForm = await GetDataAsync(guest, SurveyRoute + fixture.TargetCode);
            var repinned = repinnedForm.RootElement.GetProperty("data");
            string[] expectedRepinnedQuestionLabels = ["Revised comment", "Score", "Revised follow-up"];
            Assert.Equal(expectedRepinnedQuestionLabels, repinned.GetProperty("fields").EnumerateArray()
                .Select(field => field.GetProperty("label").GetString()));
            Assert.True(repinned.TryGetProperty("branchSnapshot", out _));
            Assert.NotEqual(branchSchemaId, newSchemaId);
            var newIdentity = early with
            {
                VersionRef = repinned.GetProperty("versionRef").GetString()!,
                SchemaDigest = repinned.GetProperty("schemaDigest").GetString()!,
            };

            using (var acceptedReplacement = await SubmitAsync(guest, fixture.TargetCode, "replacement-branch", newIdentity))
                await ReadMinimalReceiptAsync(acceptedReplacement);

            var settings = await db.Set<EventFeedbackSettings>().SingleAsync(row => row.Id == fixture.SettingsId);
            var target = await db.Set<SurveyTarget>().SingleAsync(row => row.Id == fixture.TargetId);
            target.Configure(target.VersionNo, settings, null, null, enabled: true, resultsStopped: false, receptionStopped: true);
            await db.SaveChangesAsync();
            using (var stoppedTarget = await SubmitAsync(guest, fixture.TargetCode, "target-stopped-branch", newIdentity))
                await AssertErrorAsync(stoppedTarget, HttpStatusCode.Conflict, "InvalidStateTransition");
            target.Configure(target.VersionNo, settings, null, null, enabled: true, resultsStopped: false, receptionStopped: false);
            await db.SaveChangesAsync();
            settings.SetReception(settings.VersionNo, settings.StartsAtUtc, settings.EndsAtUtc, settings.TimeZoneId, true);
            await db.SaveChangesAsync();
            using (var stopped = await SubmitAsync(guest, fixture.TargetCode, "closed-branch", newIdentity))
                await AssertErrorAsync(stopped, HttpStatusCode.Conflict, "InvalidStateTransition");
            var savedSubmissions = await db.Set<FormSubmission>().AsNoTracking()
                .Where(row => row.SurveyTargetId == fixture.TargetId).ToArrayAsync();
            Assert.Equal(4, savedSubmissions.Length);
            Assert.Equal(1, savedSubmissions.Count(row => row.PublishedSurveySchemaId == original.Id));
            Assert.Equal(2, savedSubmissions.Count(row => row.PublishedSurveySchemaId == branchSchemaId));
            Assert.Equal(1, savedSubmissions.Count(row => row.PublishedSurveySchemaId == newSchemaId));
            Assert.Equal(3, await db.Set<PublishedSurveySchema>().CountAsync(row => row.SurveyTargetId == fixture.TargetId));

            async Task<JsonElement> PostBranchCommandAsync<T>(string route, T request)
            {
                using var response = await host.PostAsync(route, request);
                return await ReadBranchCommandDataAsync(response);
            }
        });

    private static async Task<JsonElement> ReadBranchCommandDataAsync(HttpResponseMessage response)
    {
        var body = await response.Content.ReadAsStringAsync();
        Assert.True(response.IsSuccessStatusCode, body);
        using var json = JsonDocument.Parse(body);
        return json.RootElement.GetProperty("data").Clone();
    }
}
