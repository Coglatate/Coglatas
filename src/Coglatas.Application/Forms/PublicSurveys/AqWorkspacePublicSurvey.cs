using System.Text.Json;
using Coglatas.Domain.Entities;

namespace Coglatas.Application.Forms.PublicSurveys;

public sealed partial class AqPublicSurveyService
{
    private async Task<AqPublicForm?> ReadWorkspaceSurveyAsync(string codeDigest, CancellationToken token)
    {
        if (workspaceSurveys is null)
            return null;

        var survey = await workspaceSurveys.ReadWorkspaceSurveyAsync(codeDigest, token);
        if (survey is null)
            return null;

        var reason = WorkspaceReceptionReason(survey.Publication.ReceptionAt(clock.UtcNow));
        return new AqPublicForm(survey.Definition.Title, VersionReference(survey.Version), Hash(survey.Version.SnapshotJson),
            survey.Version.Fields.OrderBy(field => field.SortOrder).Select(ToPublicField).ToArray(),
            "anonymous", false, reason is null ? "open" : "closed", Hash(survey.Publication.Id.ToString("D")),
            "回答は閲覧権限のある担当者に表示されます。自由記述には個人情報を書かないでください。",
            reason, DescriptionMarkdown: survey.Definition.Description,
            Theme: ToPublicTheme(survey.Version.ReadWorkspaceAppearance()?.Theme));
    }

    private AqPublicWriteDecision DecideWorkspaceSubmission(AqWorkspacePublicSurvey survey, SubmissionIdempotency? receipt,
        AqPublicSubmissionInput input, string requestId)
    {
        if (input.Name is not null || input.AccountOptIn || input.AttemptReference is not null ||
            !TryCanonicalize(input, out var canonicalAnswers))
        {
            return Reject("ValidationFailed");
        }

        var intent = Hash(JsonSerializer.Serialize(new
        {
            input.VersionRef,
            input.SchemaDigest,
            Answers = canonicalAnswers.OrderBy(pair => pair.Key, StringComparer.Ordinal)
        }));
        var now = clock.UtcNow;
        if (receipt is not null && receipt.CanReplayAt(now))
        {
            if (!string.Equals(receipt.IntentDigest, intent, StringComparison.Ordinal))
                return Reject("IdempotencyConflict");

            var original = JsonSerializer.Deserialize<AqPublicReceipt>(receipt.ReceiptJson) ??
                throw new InvalidOperationException("Committed submission receipt has no request identity.");
            return new AqPublicWriteDecision(AqPublicCommandResult.Accept(original));
        }

        if (WorkspaceReceptionReason(survey.Publication.ReceptionAt(now)) is { } receptionReason)
            return Reject("InvalidStateTransition", receptionReason);
        if (input.VersionRef != VersionReference(survey.Version) || input.SchemaDigest != Hash(survey.Version.SnapshotJson))
            return Reject("InvalidStateTransition", "publicationChanged");
        if (now < survey.Version.PublishedAtUtc)
            return Reject("InvalidStateTransition");

        var answers = ParseCanonicalAnswers(canonicalAnswers);
        if (answers.Count == 0 || answers.Count > survey.Version.Fields.Count ||
            survey.Version.Fields.Any(field => !ValidWorkspaceAnswer(field, answers)))
        {
            return Reject("ValidationFailed");
        }
        var fieldKeys = survey.Version.Fields.Select(field => field.FieldKey).ToHashSet(StringComparer.Ordinal);
        if (answers.Keys.Any(key => !fieldKeys.Contains(key)))
            return Reject("ValidationFailed");

        var plan = new AqPublicWritePlan(intent, requestId, null, null, answers, now);
        return new AqPublicWriteDecision(AqPublicCommandResult.Accept(new AqPublicReceipt(requestId)), plan);
    }

    internal static string? WorkspaceReceptionReason(WorkspaceSurveyReceptionState state) => state switch
    {
        WorkspaceSurveyReceptionState.Open => null,
        WorkspaceSurveyReceptionState.NotStarted => "notStarted",
        WorkspaceSurveyReceptionState.WindowExpired => "windowExpired",
        _ => "manualStop",
    };

    private static bool ValidWorkspaceAnswer(FormFieldDefinition field, IReadOnlyDictionary<string, JsonElement> answers) =>
        answers.TryGetValue(field.FieldKey, out var value) ? field.ToSurveyField().Accepts(value) : !field.IsRequired;

    private static string VersionReference(FormVersion version) => version.Id.ToString("D");
}
