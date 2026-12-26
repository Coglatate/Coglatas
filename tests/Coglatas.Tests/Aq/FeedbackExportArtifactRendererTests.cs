using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Coglatas.Application.Common;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Security.Redaction;
using Coglatas.Application.SurveyFeedback;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;

namespace Coglatas.Tests.Aq;

public sealed class FeedbackExportArtifactRendererTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 1, 12, 0, 0, TimeSpan.Zero);

    [Theory]
    [InlineData("aggregate", null)]
    [InlineData("detail", null)]
    [InlineData("aggregate", "published-v2")]
    [InlineData("detail", "published-v2")]
    public void RendersAllFourFormatsFromTheSamePinnedProjection(string mode, string? versionRef)
    {
        var fixture = CreateFixture(mode, versionRef: versionRef);
        var result = fixture.Render();

        Assert.True(result.IsSuccess);
        var batch = result.Value!;
        Assert.Equal(fixture.Request.TenantId, batch.TenantId);
        Assert.Equal(fixture.Request.Id, batch.ExportRequestId);
        Assert.Equal(fixture.Execution.ClaimToken!.Value, batch.ClaimToken);
        Assert.Equal(fixture.Request.SourceDigest, batch.SourceDigest);
        Assert.Equal(Enum.GetValues<SurveyFeedbackExportArtifactFormat>(), batch.Artifacts.Select(item => item.Format));
        var expectedFormats = new[]
        {
            FeedbackExportFormat.Csv, FeedbackExportFormat.Json, FeedbackExportFormat.Xlsx, FeedbackExportFormat.Pdf
        };
        foreach (var (artifact, format) in batch.Artifacts.Zip(expectedFormats))
        {
            var expected = FeedbackCsvFormatter.Format(fixture.Selection, fixture.Source,
                new CanonicalRedactionService(), fixture.Context, format);
            Assert.True(expected.IsSuccess);
            Assert.Equal(batch.SourceDigest, expected.Value!.SourceDigest);
            Assert.Equal(expected.Value.Content, artifact.Content.ToArray());
            Assert.Equal(Convert.ToHexString(SHA256.HashData(artifact.Content.Span)), artifact.ContentSha256);
            Assert.NotEmpty(artifact.Content.ToArray());
        }
        var csv = Encoding.UTF8.GetString(batch.Artifacts[0].Content.Span);
        var json = Encoding.UTF8.GetString(batch.Artifacts[1].Content.Span);
        Assert.DoesNotContain("Synthetic hidden answer", csv);
        Assert.DoesNotContain("Synthetic hidden answer", json);
        if (mode == "detail")
        {
            Assert.Contains("Synthetic visible answer", csv);
            Assert.Contains("Synthetic visible answer", json);
        }
        Assert.Equal(SurveyFeedbackExportExecutionState.Building, fixture.Execution.State);
        Assert.Empty(fixture.Execution.Artifacts);
    }

    [Fact]
    public void RejectsStaleProjectionWithoutReturningAnyArtifact()
    {
        var fixture = CreateFixture("detail");
        var changed = fixture.Source with { PresentationVersion = fixture.Source.PresentationVersion + 1 };
        AssertRejected(fixture.Render(source: changed), "ExportExpired");

        var answers = fixture.Source.Answers.ToArray();
        answers[0] = answers[0] with { ValueJson = "\"Changed synthetic answer\"" };
        AssertRejected(fixture.Render(source: fixture.Source with { Answers = answers }), "ExportExpired");
    }

    [Fact]
    public void RejectsWrongClaimForeignRequestAndRevokedExecution()
    {
        var fixture = CreateFixture("detail");
        AssertRejected(fixture.Render(claim: Guid.NewGuid()), "ExportExpired");
        var foreign = SurveyFeedbackExportRequest.Prepare(fixture.Request.Id, Guid.NewGuid(),
            Assert.IsType<Guid>(fixture.Request.PresentationId), fixture.Request.RequesterId, fixture.Request.Mode,
            fixture.Request.ColumnsJson, fixture.Request.SourceDigest, "foreign-request", fixture.Request.ExpiresAtUtc);
        AssertRejected(fixture.Render(request: foreign), "ExportExpired");
        var cancelled = Assert.IsType<SurveyFeedbackExportExecution>(fixture.Execution.TryCancel(Now));
        AssertRejected(fixture.Render(execution: cancelled), "ExportExpired");
    }

    [Fact]
    public void RejectsUnboundScopeAndDeniedRedactionDecisionEvenForEmptyResults()
    {
        var fixture = CreateFixture("aggregate", empty: true);
        AssertRejected(fixture.Render(scope: fixture.Scope with { TenantId = Guid.NewGuid() }), "CapabilityDenied");
        AssertRejected(fixture.Render(scope: fixture.Scope with { Id = Guid.NewGuid() }), "CapabilityDenied");
        AssertRejected(fixture.Render(scope: fixture.Scope with { ResultsStopped = true }), "CapabilityDenied");
        foreach (var context in new[]
        {
            CreateContext(fixture.Request, actor: Guid.NewGuid()),
            CreateContext(fixture.Request, tenant: Guid.NewGuid()),
            CreateContext(fixture.Request, purpose: RedactionPurpose.NormalOperation),
            CreateContext(fixture.Request, module: "Other"),
            CreateContext(fixture.Request, state: RedactionAuthorizationState.Denied),
            CreateContext(fixture.Request, state: RedactionAuthorizationState.Unknown)
        })
            AssertRejected(fixture.Render(context: context), "CapabilityDenied");
    }

    [Theory]
    [InlineData("not-json", "ValidationFailed")]
    [InlineData("null", "ValidationFailed")]
    [InlineData("[]", "ValidationFailed")]
    [InlineData("[null]", "ValidationFailed")]
    [InlineData("[\"answerValue\",\"answerValue\"]", "ValidationFailed")]
    [InlineData("[\"respondentName\"]", "RestrictedFieldDenied")]
    public void RejectsInvalidOrRestrictedPersistedColumnSelection(string columnsJson, string code)
    {
        var fixture = CreateFixture("detail", columnsJson: columnsJson);
        AssertRejected(fixture.Render(), code);
    }

    [Fact]
    public void DoesNotReturnPartialBatchWhenAnAlternateFormatExceedsItsLimit()
    {
        var fixture = CreateFixture("detail", answer: new string('a', 32_768));
        var csv = FeedbackCsvFormatter.Format(fixture.Selection, fixture.Source,
            new CanonicalRedactionService(), fixture.Context);
        Assert.True(csv.IsSuccess);
        AssertRejected(fixture.Render(), "ExportTooLarge");
        Assert.Empty(fixture.Execution.Artifacts);
    }

    [Fact]
    public void RejectsExpiredLeaseAtExactBoundaryAndDuringRendering()
    {
        var fixture = CreateFixture("detail");
        fixture.Clock.UtcNow = fixture.Execution.ClaimExpiresAtUtc!.Value;
        AssertRejected(fixture.Render(), "ExportExpired");

        fixture.Clock.UtcNow = Now;
        var redaction = new ObservedRedaction(() =>
            fixture.Clock.UtcNow = fixture.Execution.ClaimExpiresAtUtc!.Value);
        AssertRejected(fixture.Render(redaction: redaction), "ExportExpired");
        Assert.True(redaction.Calls > 0);
    }

    [Fact]
    public void HonorsCancellationBeforeAndDuringRendering()
    {
        var fixture = CreateFixture("detail");
        using var cancelled = new CancellationTokenSource();
        cancelled.Cancel();
        var before = new ObservedRedaction(() => { });
        Assert.Throws<OperationCanceledException>(() => fixture.Render(redaction: before, token: cancelled.Token));
        Assert.Equal(0, before.Calls);

        using var during = new CancellationTokenSource();
        var observer = new ObservedRedaction(during.Cancel);
        Assert.Throws<OperationCanceledException>(() => fixture.Render(redaction: observer, token: during.Token));
        Assert.True(observer.Calls > 0);
        Assert.Empty(fixture.Execution.Artifacts);
    }

    private static void AssertRejected(Result<RenderedFeedbackExportBatch> result, string code)
    {
        Assert.False(result.IsSuccess);
        Assert.Null(result.Value);
        Assert.Equal(code, result.ErrorDetail!.Code);
    }

    private static AuthorizationContext CreateContext(SurveyFeedbackExportRequest request,
        Guid? actor = null, Guid? tenant = null, string module = "SurveyFeedback",
        RedactionPurpose purpose = RedactionPurpose.ExportBuild,
        RedactionAuthorizationState state = RedactionAuthorizationState.Allowed) =>
        new(actor ?? request.RequesterId, tenant ?? request.TenantId, module, purpose, "synthetic-render",
            state, request.Mode == "detail" ? FieldAccessPolicySnapshot.ThroughConfidential :
                FieldAccessPolicySnapshot.StandardAuthorized);

    private static Fixture CreateFixture(string mode, bool empty = false, string? answer = null,
        string? columnsJson = null, string? versionRef = null)
    {
        var tenant = Guid.NewGuid();
        var actor = Guid.NewGuid();
        var presentation = Guid.NewGuid();
        var scope = new PresentationFeedbackScope(tenant, presentation, Guid.NewGuid(), Guid.NewGuid(),
            Guid.NewGuid(), "Synthetic presentation", Now.AddHours(-1), Now.AddHours(1), null, false);
        var submission = new FeedbackCsvSubmission(Guid.NewGuid(), Now, 1);
        var visible = new FeedbackCsvAnswer(Guid.NewGuid(), submission.Id, Guid.NewGuid(), "comment",
            "Synthetic question", SurveyFieldType.Text, "[]", JsonSerializer.Serialize(answer ?? "Synthetic visible answer"), 1, false);
        var hidden = visible with { Id = Guid.NewGuid(), ValueJson = "\"Synthetic hidden answer\"", IsHidden = true };
        var source = new FeedbackCsvSnapshot(1, 1, 1, [new(Guid.NewGuid(), 1, false)],
            empty ? [] : [submission], empty ? [] : [visible, hidden]);
        var selection = new FeedbackCsvRequest(mode, mode == "detail" ? ["questionLabel", "answerValue"] :
            ["questionLabel", "responseCount"], versionRef);
        var seedContext = new AuthorizationContext(actor, tenant, "SurveyFeedback", RedactionPurpose.ExportBuild,
            "synthetic-render", RedactionAuthorizationState.Allowed, mode == "detail" ?
                FieldAccessPolicySnapshot.ThroughConfidential : FieldAccessPolicySnapshot.StandardAuthorized);
        var baseline = FeedbackCsvFormatter.Format(selection, source, new CanonicalRedactionService(), seedContext);
        Assert.True(baseline.IsSuccess);
        var request = SurveyFeedbackExportRequest.Prepare(Guid.NewGuid(), tenant, presentation, actor, mode,
            columnsJson ?? JsonSerializer.Serialize(selection.Columns), baseline.Value!.SourceDigest,
            "synthetic-request", Now.AddMinutes(30), versionRef);
        var execution = Assert.IsType<SurveyFeedbackExportExecution>(
            SurveyFeedbackExportExecution.Queue(request, Now).TryClaim(Now, TimeSpan.FromMinutes(2)));
        return new Fixture(request, execution, scope, source, selection, seedContext, new TestClock());
    }

    private sealed record Fixture(
        SurveyFeedbackExportRequest Request,
        SurveyFeedbackExportExecution Execution,
        PresentationFeedbackScope Scope,
        FeedbackCsvSnapshot Source,
        FeedbackCsvRequest Selection,
        AuthorizationContext Context,
        TestClock Clock)
    {
        public Result<RenderedFeedbackExportBatch> Render(
            SurveyFeedbackExportRequest? request = null, SurveyFeedbackExportExecution? execution = null,
            Guid? claim = null, PresentationFeedbackScope? scope = null, FeedbackCsvSnapshot? source = null,
            AuthorizationContext? context = null, IRedactionService? redaction = null, CancellationToken token = default) =>
            new FeedbackExportArtifactRenderer(redaction ?? new CanonicalRedactionService(), Clock).Render(
                request ?? Request, execution ?? Execution, claim ?? Execution.ClaimToken!.Value,
                scope ?? Scope, source ?? Source, context ?? Context, token);
    }

    private sealed class TestClock : IClock
    {
        public DateTimeOffset UtcNow { get; set; } = Now;
    }

    private sealed class ObservedRedaction(Action observe) : IRedactionService
    {
        private readonly CanonicalRedactionService _inner = new();
        public int Calls { get; private set; }

        public RedactionResult Redact(AuthorizationContext context, object source, RedactionProfile profile)
        {
            ++Calls;
            observe();
            return _inner.Redact(context, source, profile);
        }
    }
}
