using System.Net;
using System.Text.Json;
using Coglatas.Application.Forms.PublicSurveys;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;
using AdmissionHost = Coglatas.Tests.PostgreSql.ConversationAdmissionHostedHttpTests.AdmissionHost;

namespace Coglatas.Tests.Aq;

public sealed partial class AqPublicSurveyHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task StoredBranchValidatesPinnedAnswersAndRemainsUnavailableToGuests() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            const string followUp = "follow-up";
            var fixture = await SeedAsync(database, host, project, activity, additionalQuestion:
                new SurveyField(followUp, "Synthetic follow-up", SurveyFieldType.Boolean, true, []));
            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var inactiveId = await SeedInactiveBranchAsync(db, fixture);
            var (stored, components) = await ReadStoredBranchAsync(db, inactiveId);

            var submitted = Payload(fixture);
            var answers = submitted.Answers.ToDictionary(answer => answer.FieldKey, answer => answer.Value,
                StringComparer.Ordinal);
            var early = stored.ValidateSubmissionAnswers(answers, components);
            Assert.Null(early.Error);
            Assert.Equal([FieldKey], early.ReachedFields);
            Assert.Throws<InvalidOperationException>(() => stored.ValidateSubmissionAnswers(answers));
            Assert.Throws<InvalidOperationException>(() => stored.ValidateSubmissionAnswers(answers,
                components with { Additional = " " + components.Additional }));

            answers[followUp] = JsonSerializer.SerializeToElement(true);
            Assert.Equal(SurveyBranchAnswerError.OutsidePath, stored.ValidateSubmissionAnswers(answers, components).Error);
            answers.Remove(followUp);
            answers[FieldKey] = JsonSerializer.SerializeToElement("Synthetic answer requiring follow-up");
            var missing = stored.ValidateSubmissionAnswers(answers, components);
            Assert.Equal(SurveyBranchAnswerError.Required, missing.Error);
            Assert.Equal(followUp, missing.FieldKey);
            answers[followUp] = JsonSerializer.SerializeToElement(true);
            var continued = stored.ValidateSubmissionAnswers(answers, components);
            Assert.Null(continued.Error);
            Assert.Equal([FieldKey, followUp], continued.ReachedFields);

            using var guest = AqPostgreSqlScenario.CreateGuestClient(host);
            using (var form = await GetDataAsync(guest, SurveyRoute + fixture.TargetCode))
            {
                var data = form.RootElement.GetProperty("data");
                Assert.Equal(fixture.Digest, data.GetProperty("schemaDigest").GetString());
                Assert.Equal(fixture.VersionRef, data.GetProperty("versionRef").GetString());
                Assert.Equal([FieldKey, followUp], data.GetProperty("fields").EnumerateArray()
                    .Select(field => field.GetProperty("fieldKey").GetString()));
            }

            const string key = "synthetic-inactive-branch";
            var before = await CaptureReplayStateAsync(database, 0, fixture.TargetId);
            using (var inactiveResult = await SubmitAsync(guest, fixture.TargetCode, key,
                       submitted with { VersionRef = stored.VersionRef, SchemaDigest = stored.SchemaDigest }))
                await AssertErrorAsync(inactiveResult, HttpStatusCode.Conflict, "InvalidStateTransition");
            using (var missingLinearAnswer = await SubmitAsync(guest, fixture.TargetCode, key, submitted))
                await AssertErrorAsync(missingLinearAnswer, HttpStatusCode.BadRequest, "ValidationFailed");
            Assert.Equal(before, await CaptureReplayStateAsync(database, 0, fixture.TargetId));

            var linearPayload = submitted with
            {
                Answers = [.. submitted.Answers, new AqPublicAnswerInput(followUp, answers[followUp])]
            };
            using var accepted = await SubmitAsync(guest, fixture.TargetCode, key, linearPayload);
            var originalReceipt = await ReadMinimalReceiptAsync(accepted);
            var committedState = await CaptureReplayStateAsync(database, 1, valuesPerSubmission: 2, fixture.TargetId);
            using (var eligibleReplay = await SubmitAsync(guest, fixture.TargetCode, key, linearPayload))
                Assert.Equal(originalReceipt, await ReadMinimalReceiptAsync(eligibleReplay));
            Assert.Equal(committedState, await CaptureReplayStateAsync(database, 1, valuesPerSubmission: 2, fixture.TargetId));
            var saved = await db.Set<FormSubmission>().AsNoTracking().SingleAsync(row => row.SurveyTargetId == fixture.TargetId);
            Assert.Equal(fixture.SchemaId, saved.PublishedSurveySchemaId);
            Assert.Equal(2, await db.Set<FormSubmissionValue>().CountAsync(row => row.FormSubmissionId == saved.Id));
            Assert.Equal(1, await db.Set<SubmissionIdempotency>().CountAsync(row => row.FormSubmissionId == saved.Id));

            var healthy = await SeedAsync(database, host, project, activity, existingSettingsId: fixture.SettingsId);
            await host.LoginAsync();
            await AqOperatorHostedPostgreSqlTests.GrantOperatorAsync(database, host, project);
            var settingsRoute = $"/api/v1/core/events/{activity.Id:D}/feedback-settings";
            var readinessRoute = $"/api/v1/core/events/{activity.Id:D}/program-readiness";
            using (var ready = await GetDataAsync(host.Client, readinessRoute))
                Assert.True(ready.RootElement.GetProperty("data").GetProperty("ready").GetBoolean());

            // Model an inconsistent restored pointer. The normal publication method cannot set it.
            Assert.Equal(1, await db.Set<SurveyTarget>()
                .Where(row => row.Id == fixture.TargetId && row.TenantId == project.TenantId)
                .ExecuteUpdateAsync(update => update.SetProperty(row => row.PublishedSchemaId, inactiveId)));
            using var readiness = await GetDataAsync(host.Client, readinessRoute);
            var blocked = readiness.RootElement.GetProperty("data");
            Assert.False(blocked.GetProperty("ready").GetBoolean());
            var issue = Assert.Single(blocked.GetProperty("issues").EnumerateArray(), item =>
                item.GetProperty("code").GetString() == "ProgramQuestionsUnpublished" && item.GetProperty("blocking").GetBoolean());
            Assert.Equal(fixture.PresentationId, issue.GetProperty("presentationId").GetGuid());
            using (var rejected = await PatchAsync(host.Client, settingsRoute, new
            {
                expectedVersionNo = blocked.GetProperty("expectedVersionNo").GetInt64(), programPublished = true
            }))
                await AssertErrorAsync(rejected, HttpStatusCode.Conflict, "InvalidStateTransition");

            using (var unavailable = await guest.GetAsync(SurveyRoute + fixture.TargetCode))
                Assert.Equal(HttpStatusCode.NotFound, unavailable.StatusCode);
            using (var ineligibleReplay = await SubmitAsync(guest, fixture.TargetCode, key, linearPayload))
                await AssertErrorAsync(ineligibleReplay, HttpStatusCode.NotFound, "NotFound");
            using (var ineligibleNew = await SubmitAsync(guest, fixture.TargetCode, "synthetic-inactive-new", linearPayload))
                await AssertErrorAsync(ineligibleNew, HttpStatusCode.NotFound, "NotFound");
            Assert.Equal(committedState, await CaptureReplayStateAsync(database, 1, valuesPerSubmission: 2, fixture.TargetId));
            using var guestProgram = await GetDataAsync(guest, $"/api/v1/public/events/{fixture.ProgramCode}/presentations");
            var visible = Assert.Single(guestProgram.RootElement.GetProperty("data").GetProperty("presentations").EnumerateArray());
            Assert.Equal(healthy.TargetCode, visible.GetProperty("surveyEntryRef").GetString());
        });

    [PostgreSqlFact]
    public Task RestorePreservesTheDormantBranchPathAndHistoricalLinearAcceptance()
    {
        var server = PostgreSqlTestEnvironment.RequireConnectionString();
        return PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(server, async original =>
        {
            const string followUp = "follow-up";
            SeededSurvey fixture;
            PublishedSurveySchema originalBranch;
            PublishedSurveyComponentSnapshots originalComponents;
            await using (var host = await AdmissionHost.CreateAsync(original, configurationOverrides:
                             new Dictionary<string, string?> { ["AQ:EnablePublicSurveys"] = "true" }))
            {
                var (project, activity) = await AqPostgreSqlScenario.SeedEventAsync(original, host);
                fixture = await SeedAsync(original, host, project, activity, additionalQuestion:
                    new SurveyField(followUp, "Synthetic follow-up", SurveyFieldType.Boolean, false, []));
                await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(original);
                var inactiveId = await SeedInactiveBranchAsync(db, fixture);
                (originalBranch, originalComponents) = await ReadStoredBranchAsync(db, inactiveId);
                using var guest = AqPostgreSqlScenario.CreateGuestClient(host);
                using var accepted = await SubmitAsync(guest, fixture.TargetCode, "synthetic-restore-branch", Payload(fixture));
                await ReadMinimalReceiptAsync(accepted);
            }

            // Check the restored state without reopening an application host over the clone.
            var originalAcceptance = await CaptureReplayStateAsync(original, 1, fixture.TargetId);
            await PostgreSqlMigrationTestDatabase.WithTemporarySnapshotCloneAsync(server, original, async restored =>
            {
                await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(restored);
                var (branch, components) = await ReadStoredBranchAsync(db, originalBranch.Id);
                Assert.Equal(originalBranch.FormVersionId, branch.FormVersionId);
                Assert.Equal(originalBranch.TargetQuestionSetVersionId, branch.TargetQuestionSetVersionId);
                Assert.Equal(originalBranch.VersionRef, branch.VersionRef);
                Assert.Equal(originalBranch.SchemaDigest, branch.SchemaDigest);
                Assert.Equal(originalBranch.BranchSnapshotJson, branch.BranchSnapshotJson);
                Assert.Equal(originalComponents, components);
                Assert.Equal(fixture.SchemaId, await db.Set<SurveyTarget>().AsNoTracking()
                    .Where(target => target.Id == fixture.TargetId).Select(target => target.PublishedSchemaId).SingleAsync());

                var submission = await db.Set<FormSubmission>().AsNoTracking().SingleAsync(row => row.SurveyTargetId == fixture.TargetId);
                Assert.Equal(fixture.SchemaId, submission.PublishedSurveySchemaId);
                using var fieldLock = JsonDocument.Parse(submission.FieldLockSnapshotJson);
                Assert.Equal([FieldKey, followUp], fieldLock.RootElement.GetProperty("fieldKeys").EnumerateArray()
                    .Select(field => field.GetString()));
                var value = await db.Set<FormSubmissionValue>().AsNoTracking()
                    .SingleAsync(row => row.FormSubmissionId == submission.Id);
                using var historicalAnswer = JsonDocument.Parse(value.ValueJson);
                var answers = new Dictionary<string, JsonElement> { [FieldKey] = historicalAnswer.RootElement };
                var early = branch.ValidateSubmissionAnswers(answers, components);
                Assert.Null(early.Error);
                Assert.Equal([FieldKey], early.ReachedFields);
                answers[followUp] = JsonSerializer.SerializeToElement(true);
                Assert.Equal(SurveyBranchAnswerError.OutsidePath, branch.ValidateSubmissionAnswers(answers, components).Error);
                Assert.Equal(originalAcceptance, await CaptureReplayStateAsync(restored, 1, fixture.TargetId));
            });
        });
    }

    private static async Task<Guid> SeedInactiveBranchAsync(AppDbContext db, SeededSurvey fixture)
    {
        var target = await db.Set<SurveyTarget>().SingleAsync(row => row.Id == fixture.TargetId);
        var active = await db.Set<PublishedSurveySchema>().SingleAsync(row => row.Id == fixture.SchemaId);
        var common = await db.Set<FormVersion>().Include(row => row.Fields)
            .SingleAsync(row => row.Id == active.FormVersionId);
        var additional = await db.Set<TargetQuestionSetVersion>().Include(row => row.Fields)
            .SingleAsync(row => row.Id == active.TargetQuestionSetVersionId);
        const string layout = """
            {"version":1,"questions":[
              {"fieldKey":"comment","transitions":[
                {"condition":{"kind":"comparison","fieldKey":"comment","comparison":"equal",
                               "operand":"Synthetic audience answer"},
                 "destination":{"kind":"complete"}}
              ]},
              {"fieldKey":"follow-up","transitions":[]}
            ]}
            """;
        var revision = SurveyBranchPublication.Prepare(target, active, common, additional, additional.Number + 1,
            "synthetic-inactive-admission", layout, DateTimeOffset.UtcNow);
        var inactive = PublishedSurveySchema.AssembleInactiveBranch(target, common, revision);
        db.AddRange(revision.AdditionalVersion, inactive);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        return inactive.Id;
    }

    private static async Task<(PublishedSurveySchema Schema, PublishedSurveyComponentSnapshots Components)> ReadStoredBranchAsync(
        AppDbContext db, Guid schemaId)
    {
        var stored = await db.Set<PublishedSurveySchema>().AsNoTracking().Include(row => row.Fields)
            .ThenInclude(row => row.FormFieldDefinition).SingleAsync(row => row.Id == schemaId);
        var additionalVersions = db.Set<TargetQuestionSetVersion>().AsNoTracking();
        var components = await (from storedCommon in db.Set<FormVersion>().AsNoTracking()
                                from storedAdditional in additionalVersions
                                where storedCommon.Id == stored.FormVersionId &&
                                    storedCommon.TenantId == stored.TenantId &&
                                    storedCommon.FormDefinitionId == stored.FormDefinitionId &&
                                    storedAdditional.Id == stored.TargetQuestionSetVersionId &&
                                    storedAdditional.TenantId == stored.TenantId &&
                                    storedAdditional.SurveyTargetId == stored.SurveyTargetId
                                select new PublishedSurveyComponentSnapshots(storedCommon.SnapshotJson,
                                    storedAdditional.SnapshotJson)).SingleAsync();
        return (stored, components);
    }
}
