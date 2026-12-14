using System.Diagnostics;
using System.Diagnostics.Metrics;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;

namespace Coglatas.Application.Forms.PublicSurveys;

public sealed partial class AqPublicSurveyService(IAqPublicSurveyStore store, ICurrentUser currentUser, IClock clock,
    AqPublicAttemptPolicy? attemptPolicy = null, IAqPublicAttemptCodec? attempts = null,
    IAqWorkspacePublicSurveyStore? workspaceSurveys = null)
{
    public const int DefaultPageSize = 25;
    public const int MaximumPageSize = 100;
    public const string ResponseCapacityExhausted = "responseCapacityExhausted";
    public const int MaximumAttemptReferenceLength = 2048;
    private const int AttemptFormatVersion = 1;
    private static readonly TimeSpan AttemptLifetime = TimeSpan.FromHours(2);
    private const int MaximumRespondentNameLength = 120;
    private static readonly Meter AdmissionMeter = new("Coglatas.Aq");
    private static readonly Histogram<double> AdmissionDuration = AdmissionMeter.CreateHistogram<double>(
        "coglatas.aq.admission.duration", "s", "Time spent processing a public survey admission request.");
    private static readonly JsonSerializerOptions PublicFieldOptions = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull
    };

    public Task<AqPublicProgram?> ReadProgramAsync(string code, string? cursor, int pageSize,
        CancellationToken cancellationToken, AqProgramFilters? filters = null) =>
        store.ReadProgramAsync(Hash(code), cursor, pageSize, cancellationToken, filters);

    public async Task<AqPublicForm?> ReadFormAsync(string code, CancellationToken cancellationToken, bool requestAttempt = false)
    {
        var codeDigest = Hash(code);
        var survey = await store.ReadTargetAsync(codeDigest, GetSession(), cancellationToken);
        if (survey is null)
            return await ReadWorkspaceSurveyAsync(codeDigest, cancellationToken);
        var branchSnapshot = survey.Components is { } components
            ? ToPublicBranchSnapshot(survey.Schema.ReadSubmissionBranchSnapshot(components))
            : null;
        var fields = survey.Fields.Select(ToPublicField).ToArray();
        var now = clock.UtcNow;
        var receptionReason = ClosedReason(survey, now);
        if (receptionReason is null && IsCapacityExhausted(survey))
            receptionReason = ResponseCapacityExhausted;
        var appearance = ReadPublishedAppearance(survey);
        var theme = appearance is { RenderTheme: true } ? appearance.Theme : null;
        return new AqPublicForm(
            survey.Definition.Title, survey.Schema.VersionRef, survey.Schema.SchemaDigest, fields,
            survey.Settings.NameMode switch
            {
                SurveyNameMode.Anonymous => "anonymous",
                SurveyNameMode.OptionalName => "optionalName",
                SurveyNameMode.RequiredName => "requiredName",
                _ => throw new InvalidOperationException("Unknown name mode.")
            },
            CanOptIn(survey),
            receptionReason is null ? "open" : "closed",
            survey.Target.LocalMarkerKey,
            survey.Settings.NameMode == SurveyNameMode.Anonymous
                ? "回答は、閲覧権限のある発表者や審査員などに表示されます。自由記述には個人情報を書かないでください。"
                : "回答は、閲覧権限のある発表者や審査員などに表示されます。入力した氏名や連携したアカウントの情報は、本人情報の閲覧権限を持つ担当者にのみ表示されます。自由記述には個人情報を書かないでください。",
            receptionReason, survey.Target.RequiresConfirmation, appearance?.DescriptionMarkdown,
            ToPublicTheme(theme),
            requestAttempt && receptionReason is null ? IssueAttempt(survey, now) : null,
            BranchSnapshot: branchSnapshot, HeaderImage: survey.HeaderImage);
    }

    private static AqPublicTheme? ToPublicTheme(FormDesignTheme? theme) => theme is null ? null : new AqPublicTheme(
        theme.Background.ToString(), theme.Text.ToString(), theme.ActionBackground.ToString(), theme.ActionText.ToString(),
        JsonNamingPolicy.CamelCase.ConvertName(theme.Font.ToString()), JsonNamingPolicy.CamelCase.ConvertName(theme.Radius.ToString()),
        JsonNamingPolicy.CamelCase.ConvertName(theme.Spacing.ToString()));

    private AqPublicAttempt? IssueAttempt(AqPublicSurveyTarget survey, DateTimeOffset now)
    {
        if (attemptPolicy?.Enabled != true || attempts is null || survey.EntryGenerationId == Guid.Empty ||
            survey.Schema.BranchSnapshotJson is not null)
            return null;

        var seed = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(16));
        var expires = now + AttemptLifetime;
        var binding = new AqPublicAttemptBinding(AttemptFormatVersion, survey.Target.TenantId, survey.Target.Id,
            survey.Schema.Id, survey.EntryGenerationId, survey.Schema.VersionRef, survey.Schema.SchemaDigest,
            SurveyAttemptOrder.CurrentAlgorithmVersion, seed, now, expires);
        return new AqPublicAttempt(attempts.Protect(binding), binding.OrderAlgorithmVersion, seed, expires);
    }

    private static bool IsCurrentAttempt(AqPublicAttemptBinding? binding, AqPublicSurveyTarget survey, DateTimeOffset now) =>
        binding is not null && binding.FormatVersion == AttemptFormatVersion &&
        binding.TenantId == survey.Target.TenantId && binding.TargetId == survey.Target.Id &&
        binding.PublishedSchemaId == survey.Schema.Id && binding.EntryGenerationId == survey.EntryGenerationId &&
        binding.VersionRef == survey.Schema.VersionRef && binding.SchemaDigest == survey.Schema.SchemaDigest &&
        binding.OrderAlgorithmVersion == SurveyAttemptOrder.CurrentAlgorithmVersion &&
        binding.ExpiresAtUtc - binding.IssuedAtUtc == AttemptLifetime &&
        now >= binding.IssuedAtUtc && now < binding.ExpiresAtUtc && survey.Schema.BranchSnapshotJson is null;

    private static PublishedSurveyAppearance? ReadPublishedAppearance(AqPublicSurveyTarget survey)
    {
        if (survey.Schema.AppearanceSnapshotJson is not { } json)
            return null;

        try
        {
            return PublishedSurveyAppearance.ReadSnapshot(survey.Target, survey.Schema, json);
        }
        catch (Exception exception) when (exception is ArgumentException or JsonException or InvalidOperationException)
        {
            // An unusable optional appearance must not prevent access to the published questions.
            return null;
        }
    }

    public async Task<AqPublicCommandResult> SubmitAsync(
        string code, string? idempotencyKey, AqPublicSubmissionInput input,
        string requestId, CancellationToken cancellationToken)
    {
        long? start = AdmissionDuration.Enabled ? Stopwatch.GetTimestamp() : null;
        var outcome = "error";
        try
        {
            if (idempotencyKey is null)
            {
                outcome = "rejected";
                return AqPublicCommandResult.Reject("MissingIdempotencyKey");
            }
            if (idempotencyKey.Length is < 8 or > 128 ||
                idempotencyKey.All(character => character == ' ') ||
                idempotencyKey.Any(character => character is < ' ' or > '~'))
            {
                outcome = "rejected";
                return AqPublicCommandResult.Reject("InvalidIdempotencyKey");
            }
            if (input.AttemptReference is { } reference && (
                reference.Length is < 1 or > MaximumAttemptReferenceLength ||
                reference.Any(character => !char.IsAsciiLetterOrDigit(character) && character is not ('-' or '_'))))
            {
                outcome = "rejected";
                return AqPublicCommandResult.Reject("ValidationFailed");
            }
            var session = input.AccountOptIn ? GetSession() : null;
            var codeDigest = Hash(code);
            var keyDigest = Hash(idempotencyKey);
            var result = await store.SubmitAsync(
                codeDigest, keyDigest, session,
                (survey, receipt) => Decide(survey, receipt, session, input, requestId),
                cancellationToken);
            if (result.ErrorCode == "NotFound" && workspaceSurveys is not null)
            {
                var entryKey = Hash(codeDigest + keyDigest);
                result = await workspaceSurveys.SubmitWorkspaceSurveyAsync(codeDigest, entryKey,
                    (survey, receipt) => DecideWorkspaceSubmission(survey, receipt, input, requestId), cancellationToken);
            }
            outcome = result.Receipt is null ? "rejected" : "success";
            return result;
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            outcome = "canceled";
            throw;
        }
        finally
        {
            if (start is { } timestamp)
            {
                AdmissionDuration.Record(Stopwatch.GetElapsedTime(timestamp).TotalSeconds,
                    new KeyValuePair<string, object?>("outcome", outcome));
            }
        }
    }

    private AqPublicWriteDecision Decide(
        AqPublicSurveyTarget survey, SubmissionIdempotency? receipt,
        AqPublicSession? session, AqPublicSubmissionInput input, string requestId)
    {
        if (input.AccountOptIn && session is null)
        {
            return Reject("AuthenticationRequired");
        }
        if (!TryCanonicalize(input, out var canonicalAnswers))
        {
            return Reject("ValidationFailed");
        }

        var linkedAccount = input.AccountOptIn && survey.AccountEligible ? session?.UserId : null;
        var intent = JsonSerializer.Serialize(new
        {
            input.VersionRef, input.SchemaDigest, input.Name, input.AccountOptIn, linkedAccount,
            Answers = canonicalAnswers.OrderBy(pair => pair.Key, StringComparer.Ordinal)
        });
        // Keep the existing hash exactly for legacy clients and existing committed receipts.
        var intentDigest = input.AttemptReference is { } reference
            ? Hash(JsonSerializer.Serialize(new { Intent = intent, AttemptReference = reference }))
            : Hash(intent);
        var now = clock.UtcNow;
        if (receipt is not null && receipt.CanReplayAt(now))
        {
            if (!string.Equals(receipt.IntentDigest, intentDigest, StringComparison.Ordinal))
            {
                return Reject("IdempotencyConflict");
            }

            var original = JsonSerializer.Deserialize<AqPublicReceipt>(receipt.ReceiptJson) ??
                throw new InvalidOperationException("Committed submission receipt has no request identity.");
            return new AqPublicWriteDecision(AqPublicCommandResult.Accept(original));
        }

        if (!string.Equals(input.VersionRef, survey.Schema.VersionRef, StringComparison.Ordinal) ||
            !string.Equals(input.SchemaDigest, survey.Schema.SchemaDigest, StringComparison.Ordinal))
        {
            return Reject("InvalidStateTransition", "publicationChanged");
        }
        if (input.AttemptReference is not null && attemptPolicy?.Enabled != true)
            return Reject("ValidationFailed");

        var attemptBinding = input.AttemptReference is { } attempt ? attempts?.Unprotect(attempt) : null;
        if (input.AttemptReference is not null && !IsCurrentAttempt(attemptBinding, survey, now))
            return Reject("InvalidStateTransition", "attemptUnavailable");

        if (ClosedReason(survey, now) is { } closedReason)
            return Reject("InvalidStateTransition", closedReason);
        if (input.AccountOptIn && !CanOptIn(survey))
        {
            return Reject("ValidationFailed");
        }
        if (survey.Settings.NameMode == SurveyNameMode.Anonymous && input.Name is not null ||
            survey.Settings.NameMode == SurveyNameMode.RequiredName && string.IsNullOrWhiteSpace(input.Name) ||
            input.Name is not null && (string.IsNullOrWhiteSpace(input.Name) || input.Name.Length > MaximumRespondentNameLength))
        {
            return Reject("ValidationFailed");
        }
        if (canonicalAnswers.Count > survey.Fields.Count)
            return Reject("ValidationFailed");
        var answers = ParseCanonicalAnswers(canonicalAnswers);
        if (survey.Schema.ValidateSubmissionAnswers(answers, survey.Components).Error is not null)
        {
            return Reject("ValidationFailed");
        }
        var acceptedAt = clock.UtcNow;
        if (attemptBinding is not null && !IsCurrentAttempt(attemptBinding, survey, acceptedAt))
            return Reject("InvalidStateTransition", "attemptUnavailable");
        if (acceptedAt < survey.Schema.PublishedAtUtc)
        {
            return Reject("InvalidStateTransition");
        }
        if (ClosedReason(survey, acceptedAt) is { } currentReason)
            return Reject("InvalidStateTransition", currentReason);
        if (IsCapacityExhausted(survey))
        {
            return Reject("InvalidStateTransition", ResponseCapacityExhausted);
        }
        var plan = new AqPublicWritePlan(
            intentDigest, requestId, input.Name, linkedAccount, answers, acceptedAt);
        return new AqPublicWriteDecision(AqPublicCommandResult.Accept(new AqPublicReceipt(requestId)), plan);
    }

    private static AqPublicWriteDecision Reject(string code, string? reason = null) => new(AqPublicCommandResult.Reject(code, reason));

    private static bool CanOptIn(AqPublicSurveyTarget survey) =>
        survey.AccountEligible && survey.Settings.NameMode != SurveyNameMode.Anonymous &&
        survey.Settings.AccountBinding == SurveyAccountBinding.ExplicitOptIn;

    private static string? ClosedReason(AqPublicSurveyTarget survey, DateTimeOffset now) =>
        ReceptionClosedReason(survey.Settings, survey is { ParentCanReceive: true, Campaign: { IsEnabled: true } }, now, survey.Target);

    internal static string? ReceptionClosedReason(EventFeedbackSettings settings, bool enabled, DateTimeOffset now,
        SurveyTarget? target = null)
    {
        if (!enabled || target is { IsEnabled: false })
            return "deactivated";
        if (settings.ReceptionStopped || target is { ReceptionStopped: true })
            return "manualStop";
        if (now >= settings.EndsAtUtc || now >= target?.EndsAtUtc)
            return "windowExpired";
        if (now < settings.StartsAtUtc || now < target?.StartsAtUtc)
            return "notStarted";
        return null;
    }

    private static bool IsCapacityExhausted(AqPublicSurveyTarget survey) =>
        survey.Campaign.IsResponseCapacityExhausted || survey.Target.IsResponseCapacityExhausted;

    private AqPublicSession? GetSession() =>
        currentUser is { IsAuthenticated: true, UserId: { } userId, SessionId: { } sessionId }
            ? new AqPublicSession(userId, sessionId)
            : null;

    public static string Hash(string input) =>
        Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(input)));

    private static AqPublicField ToPublicField(FormFieldDefinition field)
    {
        var type = field.FieldType switch
        {
            SurveyFieldType.Text => "text",
            SurveyFieldType.Number => "number",
            SurveyFieldType.Scale => "scale",
            SurveyFieldType.Date => "date",
            SurveyFieldType.Boolean => "boolean",
            SurveyFieldType.SingleChoice => "singleChoice",
            SurveyFieldType.MultipleChoice => "multipleChoice",
            _ => throw new InvalidOperationException("Unknown published question type.")
        };
        var published = field.ToSurveyField();
        var options = published.Options.Count == 0
            ? null
            : published.Options.Select(option => new AqPublicOption(option.OptionKey, option.Label, option.LabelTranslations)).ToArray();
        JsonElement? constraints = null;
        if (published.Constraints is { } rules)
        {
            var projected = JsonSerializer.SerializeToElement(rules, PublicFieldOptions);
            if (projected.EnumerateObject().Any())
            {
                constraints = projected;
            }
        }
        return new AqPublicField(field.FieldKey, field.Label, field.IsRequired, type, options, constraints);
    }

    private static bool TryCanonicalize(AqPublicSubmissionInput input, out Dictionary<string, string> answers)
    {
        answers = new Dictionary<string, string>(StringComparer.Ordinal);
        if (string.IsNullOrEmpty(input.VersionRef) || input.SchemaDigest is not { Length: 64 } digest ||
            digest.Any(character => character is not (>= 'a' and <= 'f') and not (>= '0' and <= '9')))
        {
            return false;
        }

        return TryCanonicalizeAnswers(input.Answers, answers);
    }

    private static bool TryCanonicalizeAnswers(
        IReadOnlyList<AqPublicAnswerInput?>? input, Dictionary<string, string> answers)
    {
        // JSON can supply null for the list or its entries even though the API requires both.
        if (input is null)
        {
            return false;
        }

        foreach (var answer in input)
        {
            if (answer is null || string.IsNullOrEmpty(answer.FieldKey) ||
                !TryCanonicalizeValue(answer.Value, out var serialized) ||
                !answers.TryAdd(answer.FieldKey, serialized))
            {
                return false;
            }
        }
        return true;
    }

    private static bool TryCanonicalizeValue(JsonElement value, out string serialized)
    {
        switch (value.ValueKind)
        {
            case JsonValueKind.String:
                serialized = JsonSerializer.Serialize(value.GetString());
                return true;
            case JsonValueKind.True:
            case JsonValueKind.False:
                serialized = value.GetBoolean() ? "true" : "false";
                return true;
            case JsonValueKind.Number when value.TryGetDecimal(out var numeric):
                serialized = numeric.ToString("G29", CultureInfo.InvariantCulture);
                return true;
            case JsonValueKind.Array:
                var keys = new SortedSet<string>(StringComparer.Ordinal);
                foreach (var option in value.EnumerateArray())
                {
                    if (option.ValueKind != JsonValueKind.String ||
                        option.GetString() is not { Length: > 0 } key || !keys.Add(key))
                    {
                        serialized = string.Empty;
                        return false;
                    }
                }
                serialized = JsonSerializer.Serialize(keys);
                return true;
            default:
                serialized = string.Empty;
                return false;
        }
    }

    private static Dictionary<string, JsonElement> ParseCanonicalAnswers(IReadOnlyDictionary<string, string> values)
    {
        var answers = new Dictionary<string, JsonElement>(values.Count, StringComparer.Ordinal);
        foreach (var (key, serialized) in values)
        {
            using var value = JsonDocument.Parse(serialized);
            answers.Add(key, value.RootElement.Clone());
        }
        return answers;
    }
}
