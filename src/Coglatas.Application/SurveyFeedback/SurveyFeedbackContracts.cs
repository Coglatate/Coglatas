using System.Text.Json;
using System.Text.Json.Serialization;

namespace Coglatas.Application.SurveyFeedback;

public sealed record PresentationFeedbackScope(
    Guid TenantId,
    Guid Id,
    Guid EventId,
    Guid ProjectId,
    Guid WorkspaceId,
    string Title,
    DateTimeOffset StartsAtUtc,
    DateTimeOffset EndsAtUtc,
    string? Venue,
    bool ResultsStopped);

public sealed record FeedbackEventScope(Guid Id, Guid ProjectId, Guid WorkspaceId);

public sealed record PresentationFeedbackSummary(Guid Id, Guid EventId, string Title,
    DateTimeOffset StartAt, DateTimeOffset EndAt, string? Venue);

public sealed record FeedbackActionCapabilities(bool Report, bool Invite, bool PrivateNote, bool Share,
    bool ExportAggregate, bool ExportDetail);

public sealed record PresentationWorkspace(PresentationFeedbackSummary Presentation, IReadOnlyList<string> Relations,
    FeedbackActionCapabilities Capabilities);

public sealed record FeedbackPage<T>(IReadOnlyList<T> Items,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? NextCursor = null);

public sealed record FeedbackPagePosition(DateTimeOffset SubmittedAt, Guid Id);

public sealed record FeedbackCursorScope(Guid TenantId, Guid UserId, Guid? PresentationId, string Query);

public interface ISurveyFeedbackCursor
{
    string Write(FeedbackCursorScope scope, FeedbackPagePosition position);
    bool TryRead(string cursor, FeedbackCursorScope scope, out FeedbackPagePosition? position);
}

public sealed record FeedbackValueSnapshot(
    Guid Id,
    string FieldKey,
    string FieldType,
    string CompatibilityStamp,
    string ValueJson,
    bool IsHidden,
    long VisibilityVersionNo = 1,
    string? Label = null,
    string? OptionsJson = null);

public sealed record SurveyFeedbackSnapshot(
    Guid Id,
    Guid PresentationId,
    DateTimeOffset SubmittedAt,
    IReadOnlyList<FeedbackValueSnapshot> Answers);

public sealed record FeedbackAnswer(
    Guid Id,
    string FieldKey,
    string Visibility,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] JsonElement? Value,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] long? VisibilityVersionNo,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Label,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<string?>? ChoiceLabels = null);

public sealed record FeedbackRow(Guid Id, Guid PresentationId, DateTimeOffset SubmittedAt,
    IReadOnlyList<FeedbackAnswer> Answers);

public sealed record FeedbackOptionCount(string OptionKey, long Responses,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<string>? Labels = null);

public sealed record FeedbackQuestionSummary(string FieldKey, long Denominator,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<FeedbackOptionCount>? Distribution,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] decimal? Mean,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<string>? Labels = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] FeedbackNumericStatistics? Statistics = null);

public sealed record FeedbackSummary(long Responses, IReadOnlyList<FeedbackQuestionSummary> Questions,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] FeedbackSummaryVersions? PublicationVersions = null);

public sealed record FeedbackSummaryVersion(string VersionRef, DateTimeOffset PublishedAtUtc);
public sealed record FeedbackSummaryVersions(IReadOnlyList<FeedbackSummaryVersion> Items, bool HasMore);

public sealed record FeedbackSummaryInput(long Count, IReadOnlyList<FeedbackValueSnapshot> Values,
    FeedbackSummaryVersions? PublicationVersions = null);

public sealed record WorkspaceSurveyDay(DateOnly DateUtc, long Responses);
public sealed record WorkspaceSurveySummaryInput(FeedbackSummaryInput Summary, IReadOnlyList<WorkspaceSurveyDay> Trend);

public sealed record WorkspaceSurveyResponseSnapshot(Guid Id, DateTimeOffset SubmittedAt,
    IReadOnlyList<FeedbackValueSnapshot> Answers);

public sealed record WorkspaceResponseCatalogueQuery(Guid? VersionId, string Order,
    DateTimeOffset? SubmittedFrom, DateTimeOffset? SubmittedBefore, string? Search, string? QuestionKey);

public sealed record WorkspaceResponseCatalogueRow(Guid Id, DateTimeOffset SubmittedAt, Guid VersionId, int VersionNo);
public sealed record WorkspaceResponseCatalogueSnapshot(
    IReadOnlyList<WorkspaceResponseCatalogueRow> Items, long Total, long MatchingTotal);
public sealed record WorkspaceResponseDetailSnapshot(
    WorkspaceResponseCatalogueRow Response, IReadOnlyList<FeedbackValueSnapshot> Answers);

public interface IWorkspaceSurveyResultsRepository
{
    Task<WorkspaceResponseCatalogueSnapshot> ReadWorkspaceResponseCatalogueAsync(
        Guid tenantId, Guid publicationId, WorkspaceResponseCatalogueQuery query, FeedbackPagePosition? after,
        int take, CancellationToken token);
    Task<WorkspaceResponseDetailSnapshot?> ReadWorkspaceResponseDetailAsync(
        Guid tenantId, Guid publicationId, Guid responseId, CancellationToken token);
    Task<IReadOnlyList<WorkspaceSurveyResponseSnapshot>> ReadWorkspaceResponsesAsync(
        Guid tenantId, Guid publicationId, Guid versionId, FeedbackPagePosition? after, int take, CancellationToken token);
    Task<WorkspaceSurveySummaryInput> ReadWorkspaceSummaryAsync(
        Guid tenantId, Guid publicationId, Guid versionId, DateTimeOffset? from, DateTimeOffset? before, CancellationToken token);
}

public interface ISurveyFeedbackRepository
{
    Task<PresentationFeedbackScope?> GetScopeAsync(Guid tenantId, Guid presentationId, CancellationToken cancellationToken);
    Task<bool> IsInvitationEnabledAsync(Guid tenantId, Guid eventId, CancellationToken cancellationToken);
    Task<FeedbackEventScope?> GetEventScopeAsync(Guid tenantId, Guid eventId, CancellationToken cancellationToken);
    Task<IReadOnlyList<PresentationFeedbackScope>> GetCandidateScopesAsync(Guid tenantId,
        CancellationToken cancellationToken);
    Task<(bool Presenter, bool Reviewer)> GetAssignmentsAsync(Guid tenantId, Guid presentationId, Guid userId,
        CancellationToken cancellationToken);
    Task<IReadOnlyList<Guid>> GetActiveGrantIssuersAsync(Guid tenantId, Guid presentationId, Guid userId,
        DateTimeOffset now, CancellationToken cancellationToken);
    Task<IReadOnlyList<SurveyFeedbackSnapshot>> ReadAsync(Guid tenantId, Guid presentationId, string? fieldKey,
        string visibility, FeedbackPagePosition? after, int take, string? versionRef, CancellationToken cancellationToken);
    Task<FeedbackSummaryInput> ReadSummaryAsync(Guid tenantId, Guid presentationId, string? fieldKey,
        string? versionRef, CancellationToken cancellationToken, bool includeVersions = false, string? versionsAfter = null);
}
