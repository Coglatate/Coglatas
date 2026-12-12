using System.Diagnostics.Metrics;
using System.Text.Json;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Forms.PublicSurveys;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Web.Security;
using Microsoft.AspNetCore.DataProtection;

namespace Coglatas.Tests.Forms;

[Trait("Feature", "AQ")]
public sealed class AqPublicSurveyReplayTests
{
    private static readonly DateTimeOffset Start = new(2026, 11, 24, 9, 0, 0, TimeSpan.Zero);

    [Fact]
    public async Task AttemptReferenceBindsTheLinearPinAndExpiresIndependentlyOfTheReceipt()
    {
        var (_, store) = Create();
        var clock = new FixedClock();
        var provider = new EphemeralDataProtectionProvider();
        var codec = new AqPublicAttemptCodec(provider);
        var service = new AqPublicSurveyService(store, new Guest(), clock, new(true), codec);
        var legacy = await service.ReadFormAsync("public-code", CancellationToken.None);
        Assert.Null(legacy!.Attempt);
        var first = (await service.ReadFormAsync("public-code", CancellationToken.None, requestAttempt: true))!.Attempt!;
        var second = (await service.ReadFormAsync("public-code", CancellationToken.None, requestAttempt: true))!.Attempt!;
        Assert.NotEqual(first.Reference, second.Reference);
        Assert.NotEqual(first.OrderSeed, second.OrderSeed);
        Assert.Equal(SurveyAttemptOrder.CurrentAlgorithmVersion, first.OrderAlgorithmVersion);
        Assert.Equal(clock.UtcNow.AddHours(2), first.ExpiresAtUtc);
        Assert.Null(codec.Unprotect(provider.CreateProtector("Coglatas.Aq.PublicEntry.v1").Protect("synthetic")));

        var input = new AqPublicSubmissionInput(legacy.VersionRef, legacy.SchemaDigest,
            [new("text", JsonSerializer.SerializeToElement("Synthetic answer"))], null, false, first.Reference);
        var invalidReference = await service.SubmitAsync("public-code", "invalid-attempt", input with { AttemptReference = "synthetic" },
            "uncommitted", CancellationToken.None);
        Assert.Equal("attemptUnavailable", invalidReference.Reason);

        var commit = await service.SubmitAsync("public-code", "attempt-commit", input, "original", CancellationToken.None);
        Assert.Equal("original", commit.Receipt?.RequestId);
        var disabled = new AqPublicSurveyService(store, new Guest(), clock, new(false), codec);
        var disabledReplay = await disabled.SubmitAsync("public-code", "attempt-commit", input, "flag-off-replay",
            CancellationToken.None);
        Assert.Equal("original", disabledReplay.Receipt?.RequestId);
        var disabledNew = await disabled.SubmitAsync("public-code", "attempt-new", input, "flag-off-write",
            CancellationToken.None);
        Assert.Equal("ValidationFailed", disabledNew.ErrorCode);
        store.Survey = store.Survey with { EntryGenerationId = Guid.NewGuid() };
        var successorRejects = await service.SubmitAsync("successor-code", "attempt-different-key", input, "uncommitted", CancellationToken.None);
        Assert.Equal("attemptUnavailable", successorRejects.Reason);
        store.Survey = store.Survey with { EntryGenerationId = codec.Unprotect(first.Reference)!.EntryGenerationId };
        clock.UtcNow = first.ExpiresAtUtc;
        var expiredNewIntent = await service.SubmitAsync("public-code", "attempt-new-key", input, "uncommitted", CancellationToken.None);
        Assert.Equal("attemptUnavailable", expiredNewIntent.Reason);
        store.Survey = store.Survey with { EntryGenerationId = Guid.NewGuid() };
        var replay = await service.SubmitAsync("successor-code", "attempt-commit", input, "replayed", CancellationToken.None);
        Assert.Equal("original", replay.Receipt?.RequestId);
        var conflicting = await service.SubmitAsync("successor-code", "attempt-commit",
            input with { AttemptReference = second.Reference }, "changed", CancellationToken.None);
        Assert.Equal("IdempotencyConflict", conflicting.ErrorCode);
        clock.UtcNow = first.ExpiresAtUtc.AddHours(22);
        var expired = await service.SubmitAsync("successor-code", "attempt-commit", input, "expired", CancellationToken.None);
        Assert.Null(expired.Receipt);
        Assert.Equal(1, store.Commits);
    }

    [Fact]
    public async Task AttemptIssuanceIsDisabledByDefaultAndIgnoresDormantBranches()
    {
        var (disabled, store) = Create();
        Assert.Null((await disabled.ReadFormAsync("public-code", CancellationToken.None, requestAttempt: true))!.Attempt);
        var (_, dormant) = Create(branchDecisionOnly: true);
        var service = new AqPublicSurveyService(dormant, new Guest(), new FixedClock(), new(true),
            new AqPublicAttemptCodec(new EphemeralDataProtectionProvider()));
        Assert.Null((await service.ReadFormAsync("public-code", CancellationToken.None, requestAttempt: true))!.Attempt);
        Assert.Equal(0, store.Commits);
    }

    [Fact]
    public async Task ReorderedFieldsOptionsAndEquivalentDecimalsRecoverTheOriginalReceipt()
    {
        var (service, store) = Create();
        var first = await SubmitAsync(service, store, "retry-key-1", "request-original",
            """[{"fieldKey":"number","value":1.0},{"fieldKey":"choices","value":["B","A"]},{"fieldKey":"text","value":" original "} ]""");
        var retry = await SubmitAsync(service, store, "retry-key-1", "request-retry",
            """[{"fieldKey":"text","value":" original "},{"fieldKey":"choices","value":["A","B"]},{"fieldKey":"number","value":1e0} ]""");
        var changed = await SubmitAsync(service, store, "retry-key-1", "request-changed",
            """[{"fieldKey":"number","value":1},{"fieldKey":"choices","value":["A","B"]},{"fieldKey":"text","value":"original"} ]""");

        Assert.Equal("request-original", first.Receipt?.RequestId);
        Assert.Equal("request-original", retry.Receipt?.RequestId);
        Assert.Equal("IdempotencyConflict", changed.ErrorCode);
        Assert.Equal(1, store.Commits);
    }

    [Fact]
    public async Task DuplicateFieldAndUnknownOptionFailBeforeCreatingAReceipt()
    {
        var (service, store) = Create();
        var duplicate = await SubmitAsync(service, store, "retry-key-2", "request-duplicate",
            """[{"fieldKey":"number","value":1},{"fieldKey":"number","value":2}]""");
        var unknown = await SubmitAsync(service, store, "retry-key-2", "request-unknown",
            """[{"fieldKey":"choices","value":["X"]}]""");

        Assert.Equal("ValidationFailed", duplicate.ErrorCode);
        Assert.Equal("ValidationFailed", unknown.ErrorCode);
        Assert.Equal(0, store.Commits);
    }

    [Theory]
    [InlineData("null")]
    [InlineData("[null]")]
    public async Task NullAnswerListAndEntriesDoNotCreateAReceipt(string answers)
    {
        var (service, store) = Create();

        var result = await SubmitAsync(service, store, "retry-key-3", "request-null-answers", answers);

        Assert.Equal("ValidationFailed", result.ErrorCode);
        Assert.Equal(0, store.Commits);
    }

    [Fact]
    public async Task ABranchedAdmissionDecisionRejectsUnvisitedValuesBeforePreparingAWrite()
    {
        var (service, store) = Create(branchDecisionOnly: true);
        var invalid = await SubmitAsync(service, store, "retry-key-4", "request-unvisited",
            """[{"fieldKey":"number","value":1},{"fieldKey":"text","value":"unvisited"}]""");
        var valid = await SubmitAsync(service, store, "retry-key-4", "request-reached",
            """[{"fieldKey":"number","value":1}]""");

        Assert.Equal("ValidationFailed", invalid.ErrorCode);
        Assert.Equal("request-reached", valid.Receipt?.RequestId);
        Assert.Equal(0, store.Commits);
    }

    [Fact]
    public async Task AdmissionMetricRecordsOnlyTheBoundedOutcomeForEachRequest()
    {
        // Ignore measurements from any other tests sharing the same static meter.
        var isMeasured = new AsyncLocal<bool>();
        var measurements = new List<(double Seconds, KeyValuePair<string, object?>[] Tags)>();
        using var listener = new MeterListener();
        listener.InstrumentPublished = (instrument, subscriber) =>
        {
            if (instrument.Meter.Name == "Coglatas.Aq" && instrument.Name == "coglatas.aq.admission.duration")
            {
                Assert.Equal("s", instrument.Unit);
                subscriber.EnableMeasurementEvents(instrument);
            }
        };
        listener.SetMeasurementEventCallback<double>((_, seconds, tags, _) =>
        {
            if (isMeasured.Value)
                measurements.Add((seconds, tags.ToArray()));
        });
        listener.Start();

        var (service, store) = Create();
        const string answers = """[{"fieldKey":"text","value":"synthetic answer body"}]""";
        const string key = "synthetic-key";
        var parsed = JsonSerializer.Deserialize<AqPublicAnswerInput[]>(answers, JsonSerializerOptions.Web)!;
        var input = new AqPublicSubmissionInput(store.Survey.Schema.VersionRef, store.Survey.Schema.SchemaDigest,
            parsed, null, false);

        isMeasured.Value = true;
        try
        {
            await SubmitAsync(service, store, key, "synthetic-request", answers);
            await SubmitAsync(service, store, key, "synthetic-replay", answers);
            await SubmitAsync(service, store, "short", "synthetic-rejected", answers);
            store.AdmissionFailure = new IOException("Synthetic database failure.");
            await Assert.ThrowsAsync<IOException>(() => SubmitAsync(service, store, key, "synthetic-failed", answers));
            store.AdmissionFailure = null;
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => service.SubmitAsync(
                "synthetic-public-code", key, input, "synthetic-canceled", new CancellationToken(canceled: true)));
        }
        finally
        {
            isMeasured.Value = false;
        }

        Assert.Equal(1, store.Commits);
        Assert.Equal(new[] { "success", "success", "rejected", "error", "canceled" }, measurements.Select(sample =>
        {
            Assert.True(sample.Seconds >= 0);
            var tag = Assert.Single(sample.Tags);
            Assert.Equal("outcome", tag.Key);
            return Assert.IsType<string>(tag.Value);
        }));
    }

    private static Task<AqPublicCommandResult> SubmitAsync(
        AqPublicSurveyService service, ReceiptStore store, string key, string requestId, string answers)
    {
        var parsed = JsonSerializer.Deserialize<AqPublicAnswerInput[]>(answers, JsonSerializerOptions.Web);
        return service.SubmitAsync("public-code", key,
            new AqPublicSubmissionInput(store.Survey.Schema.VersionRef, store.Survey.Schema.SchemaDigest, parsed!, null, false),
            requestId, CancellationToken.None);
    }

    private static (AqPublicSurveyService Service, ReceiptStore Store) Create(bool branchDecisionOnly = false)
    {
        var project = new Project { TenantId = Guid.NewGuid(), WorkspaceId = Guid.NewGuid() };
        var activity = new ActivityEvent { TenantId = project.TenantId, ProjectId = project.Id };
        var settings = EventFeedbackSettings.Create(activity, Start, Start.AddHours(1), "UTC");
        var presentation = Presentation.Create(activity, "Synthetic presentation", null, Start, Start.AddHours(1));
        var definition = FormDefinition.Create(project.TenantId, Guid.NewGuid(), null, null, project.Id, FormPurpose.Survey, "Survey");
        var campaign = SurveyCampaign.Create(activity, project, definition);
        campaign.SetPublication(campaign.VersionNo, true, true);
        var target = SurveyTarget.Create(campaign, presentation, "synthetic-marker");
        target.Configure(target.VersionNo, settings, null, null, true, false);
        var common = FormVersion.Publish(definition, 1,
            [
                new SurveyField("number", "Number", SurveyFieldType.Number, false, []),
                new SurveyField("choices", "Choices", SurveyFieldType.MultipleChoice, false, [new("A", "A"), new("B", "B")]),
                new SurveyField("text", "Text", SurveyFieldType.Text, false, [])
            ], Start);
        var extra = TargetQuestionSetVersion.Publish(target, 1, [], Start);
        var schema = PublishedSurveySchema.Compose(target, common, extra, "version-original", Start);
        target.Publish(target.VersionNo, schema);
        PublishedSurveyComponentSnapshots? components = null;
        if (branchDecisionOnly)
        {
            const string layout = """
                {"version":1,"questions":[
                  {"fieldKey":"number","transitions":[
                    {"condition":{"kind":"comparison","fieldKey":"number","comparison":"equal","operand":1},
                     "destination":{"kind":"complete"}}
                  ]},
                  {"fieldKey":"choices","transitions":[]},
                  {"fieldKey":"text","transitions":[]}
                ]}
                """;
            var revision = SurveyBranchPublication.Prepare(target, schema, common, extra, 2, "branch-version", layout, Start);
            schema = PublishedSurveySchema.AssembleInactiveBranch(target, common, revision);
            components = new PublishedSurveyComponentSnapshots(common.SnapshotJson, revision.AdditionalVersion.SnapshotJson);
        }
        var store = new ReceiptStore(new AqPublicSurveyTarget(target, schema, settings, campaign, definition,
            common.Fields, false, Components: components, EntryGenerationId: Guid.NewGuid()), branchDecisionOnly);
        return (new AqPublicSurveyService(store, new Guest(), new FixedClock()), store);
    }

    private sealed class FixedClock : IClock
    {
        public DateTimeOffset UtcNow { get; set; } = Start.AddMinutes(10);
    }

    private sealed class Guest : ICurrentUser
    {
        public Guid? UserId => null;
        public Guid? SessionId => null;
        public string? Email => null;
        public SystemRole? SystemRole => null;
        public bool IsAuthenticated => false;
    }

    private sealed class ReceiptStore(AqPublicSurveyTarget initial, bool decisionOnly) : IAqPublicSurveyStore
    {
        private SubmissionIdempotency? _receipt;

        public AqPublicSurveyTarget Survey { get; set; } = initial;
        public int Commits { get; private set; }
        public Exception? AdmissionFailure { get; set; }

        public Task<AqPublicProgram?> ReadProgramAsync(string codeDigest, string? cursor, int pageSize, CancellationToken cancellationToken,
            AqProgramFilters? filters = null) =>
            Task.FromResult<AqPublicProgram?>(null);

        public Task<AqPublicSurveyTarget?> ReadTargetAsync(string codeDigest, AqPublicSession? session, CancellationToken cancellationToken) =>
            Task.FromResult<AqPublicSurveyTarget?>(Survey);

        public Task<AqPublicCommandResult> SubmitAsync(
            string codeDigest, string keyDigest, AqPublicSession? session,
            Func<AqPublicSurveyTarget, SubmissionIdempotency?, AqPublicWriteDecision> decide,
            CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (AdmissionFailure is { } error)
                throw error;
            var decision = decide(Survey, _receipt?.KeyDigest == keyDigest ? _receipt : null);
            if (!decisionOnly && decision.Plan is { } plan)
            {
                var submission = FormSubmission.SubmitSurvey(Survey.Definition, Survey.Target, Survey.Schema, plan.Answers, plan.SubmittedAt);
                _receipt = SubmissionIdempotency.Record(submission, keyDigest, plan.IntentDigest,
                    JsonSerializer.Serialize(new AqPublicReceipt(plan.RequestId)));
                Commits++;
            }
            return Task.FromResult(decision.Result);
        }
    }
}
