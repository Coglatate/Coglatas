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

            var formVersionNo = await db.Set<FormDefinition>().AsNoTracking().Where(row => row.Id == original.FormDefinitionId)
                .Select(row => row.VersionNo).SingleAsync();
            using var saveDraft = new HttpRequestMessage(HttpMethod.Put, formRoute + "/question-draft")
            {
                Content = JsonContent.Create(new
                {
                    expectedVersionNo = 0,
                    fields = new[]
                    {
                        new { fieldKey = FieldKey, label = "Comment", type = "text", required = true },
                        new { fieldKey = "score", label = "Score", type = "number", required = false },
                    },
                    branch = new { rules = rules.RootElement },
                }),
            };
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
            Assert.Equal(new[] { FieldKey, "score", followUp },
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
            using (var completed = await SubmitAsync(guest, fixture.TargetCode, "completed-path", early))
                await ReadMinimalReceiptAsync(completed);

            var settings = await db.Set<EventFeedbackSettings>().SingleAsync(row => row.Id == fixture.SettingsId);
            var target = await db.Set<SurveyTarget>().SingleAsync(row => row.Id == fixture.TargetId);
            target.Configure(target.VersionNo, settings, null, null, enabled: true, resultsStopped: false, receptionStopped: true);
            await db.SaveChangesAsync();
            using (var stoppedTarget = await SubmitAsync(guest, fixture.TargetCode, "target-stopped-branch", early))
                await AssertErrorAsync(stoppedTarget, HttpStatusCode.Conflict, "InvalidStateTransition");
            target.Configure(target.VersionNo, settings, null, null, enabled: true, resultsStopped: false, receptionStopped: false);
            await db.SaveChangesAsync();
            settings.SetReception(settings.VersionNo, settings.StartsAtUtc, settings.EndsAtUtc, settings.TimeZoneId, true);
            await db.SaveChangesAsync();
            using (var stopped = await SubmitAsync(guest, fixture.TargetCode, "closed-branch", early))
                await AssertErrorAsync(stopped, HttpStatusCode.Conflict, "InvalidStateTransition");
            var savedSubmissions = await db.Set<FormSubmission>().AsNoTracking()
                .Where(row => row.SurveyTargetId == fixture.TargetId).ToArrayAsync();
            Assert.Equal(3, savedSubmissions.Length);
            Assert.Equal(1, savedSubmissions.Count(row => row.PublishedSurveySchemaId == original.Id));
            Assert.Equal(2, savedSubmissions.Count(row => row.PublishedSurveySchemaId == branchSchemaId));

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
