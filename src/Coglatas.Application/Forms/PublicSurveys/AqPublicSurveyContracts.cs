using System.Text.Json;
using System.Text.Json.Serialization;
using Coglatas.Domain.Entities;

namespace Coglatas.Application.Forms.PublicSurveys;

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record AqPublicAnswerInput(
    [property: JsonRequired] string FieldKey,
    [property: JsonRequired] JsonElement Value);

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record AqPublicSubmissionInput(
    [property: JsonRequired] string VersionRef,
    [property: JsonRequired] string SchemaDigest,
    [property: JsonRequired] IReadOnlyList<AqPublicAnswerInput> Answers,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Name,
    bool AccountOptIn,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? AttemptReference = null);

public sealed record AqPublicProgram(
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Title,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? TimeZone,
    IReadOnlyList<AqPublicProgramEntry> Presentations,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? NextCursor,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<string>? Filters = null);

public sealed record AqProgramFilters(string? Search, string? Venue, DateTimeOffset? FromUtc, DateTimeOffset? UntilUtc)
{
    public const int MaximumTextLength = 160;
}

public sealed record AqPublicProgramEntry(
    string SurveyEntryRef,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Title,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] DateTimeOffset? StartAt,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] DateTimeOffset? EndAt,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Venue,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<string>? PresenterDisplayNames = null);

public sealed record AqPublicOption(string OptionKey, string Label,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] SurveyLabelTranslations? LabelTranslations = null);

public sealed record AqPublicField(
    string FieldKey,
    string Label,
    bool Required,
    string Type,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<AqPublicOption>? Options,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] JsonElement? Constraints);

public sealed record AqPublicForm(
    string Title,
    string VersionRef,
    string SchemaDigest,
    IReadOnlyList<AqPublicField> Fields,
    string NameMode,
    bool AccountOptInAvailable,
    string ReceptionState,
    string LocalMarkerKey,
    string Notice,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? ReceptionReason = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool RequiresConfirmation = false,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? DescriptionMarkdown = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] AqPublicTheme? Theme = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] AqPublicAttempt? Attempt = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] JsonElement? BranchSnapshot = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] AqPublicHeaderImage? HeaderImage = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] WorkspaceSurveyLocalizedContent? ContentLocalization = null);

public sealed record AqPublicHeaderImage(Guid Id, bool IsDecorative, string AlternativeText, string Placement);

public sealed record AqPublicTheme(string Background, string Text, string ActionBackground,
    string ActionText, string Font, string Radius, string Spacing);

public sealed record AqPublicReceipt(string RequestId,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? ConfirmationMessage = null);

public sealed record AqPublicCommandResult(string? ErrorCode, AqPublicReceipt? Receipt = null, string? Reason = null)
{
    public static AqPublicCommandResult Reject(string code, string? reason = null) => new(code, Reason: reason);
    public static AqPublicCommandResult Accept(AqPublicReceipt receipt) => new(null, receipt);
}

public sealed record AqPublicSession(Guid UserId, Guid SessionId);

public sealed record AqPublicSurveyTarget(
    SurveyTarget Target,
    PublishedSurveySchema Schema,
    EventFeedbackSettings Settings,
    SurveyCampaign Campaign,
    FormDefinition Definition,
    IReadOnlyList<FormFieldDefinition> Fields,
    bool AccountEligible,
    bool ParentCanReceive = true,
    PublishedSurveyComponentSnapshots? Components = null, Guid EntryGenerationId = default,
    Guid WorkspaceId = default, AqPublicHeaderImage? HeaderImage = null);

public sealed record AqPublicWritePlan(
    string IntentDigest,
    string RequestId,
    string? RespondentName,
    Guid? AccountUserId,
    IReadOnlyDictionary<string, JsonElement> Answers,
    DateTimeOffset SubmittedAt);

public sealed record AqPublicWriteDecision(AqPublicCommandResult Result, AqPublicWritePlan? Plan = null);

public sealed record AqWorkspacePublicSurvey(WorkspaceSurveyPublication Publication, FormDefinition Definition, FormVersion Version,
    AqPublicHeaderImage? HeaderImage = null);

public interface IAqWorkspacePublicSurveyStore
{
    Task<AqWorkspacePublicSurvey?> ReadWorkspaceSurveyAsync(string codeDigest, CancellationToken cancellationToken);
    Task<byte[]?> ReadWorkspaceSurveyHeaderAsync(string codeDigest, Guid headerId, CancellationToken cancellationToken);

    Task<AqPublicCommandResult> SubmitWorkspaceSurveyAsync(string codeDigest, string entryKeyDigest,
        Func<AqWorkspacePublicSurvey, SubmissionIdempotency?, AqPublicWriteDecision> decide,
        CancellationToken cancellationToken);
}

public interface IAqPublicSurveyStore
{
    Task<byte[]?> ReadEventSurveyHeaderAsync(string codeDigest, Guid headerId, AqPublicSession? session,
        CancellationToken cancellationToken) => Task.FromResult<byte[]?>(null);

    Task<AqPublicProgram?> ReadProgramAsync(string codeDigest, string? cursor, int pageSize, CancellationToken cancellationToken,
        AqProgramFilters? filters = null);

    Task<AqPublicSurveyTarget?> ReadTargetAsync(string codeDigest, AqPublicSession? session, CancellationToken cancellationToken);

    /// <summary>
    /// Resolve and revalidate the current code and parent before loading a receipt. Serialize competing key writers.
    /// Run the supplied decision against the revalidated snapshot and commit any accepted plan and receipt together.
    /// </summary>
    Task<AqPublicCommandResult> SubmitAsync(
        string codeDigest,
        string keyDigest,
        AqPublicSession? session,
        Func<AqPublicSurveyTarget, SubmissionIdempotency?, AqPublicWriteDecision> decide,
        CancellationToken cancellationToken);
}

public sealed class AqInvalidProgramCursorException() : Exception("The public program cursor is invalid.");

public sealed record AqProgramCursor(Guid EventId, Guid CodeId, DateTimeOffset StartsAtUtc, Guid PresentationId, string? FilterScope = null);

public interface IAqPublicProjectionCodec
{
    string ProtectEntry(string code);
    string? UnprotectEntry(string protectedCode);
    string ProtectCursor(AqProgramCursor cursor);
    AqProgramCursor? UnprotectCursor(string protectedCursor);
}


public sealed record AqPublicAttempt(string Reference, int OrderAlgorithmVersion, string OrderSeed, DateTimeOffset ExpiresAtUtc);
public sealed record AqPublicAttemptPolicy(bool Enabled);
public sealed record AqPublicAttemptBinding(int FormatVersion, Guid TenantId, Guid TargetId, Guid PublishedSchemaId,
    Guid EntryGenerationId, string VersionRef, string SchemaDigest, int OrderAlgorithmVersion, string OrderSeed,
    DateTimeOffset IssuedAtUtc, DateTimeOffset ExpiresAtUtc);

public interface IAqPublicAttemptCodec
{
    string Protect(AqPublicAttemptBinding binding);
    AqPublicAttemptBinding? Unprotect(string reference);
}
