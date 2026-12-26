using System.Text.Json;
using System.Text.Json.Serialization;
using Coglatas.Application.Common;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;

namespace Coglatas.Application.SurveyFeedback.Csv;

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record FeedbackCsvRequest(string? Mode, IReadOnlyList<string>? Columns, string? VersionRef = null);

public sealed record FeedbackCsvQueued(Guid ExportRequestId, string State)
{
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Execution { get; init; }
}

public sealed record FeedbackCsvRequestReceipt(FeedbackCsvQueued Data, string RequestId);

public sealed record FeedbackCsvStatus(
    Guid ExportRequestId,
    string State,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] DateTimeOffset? ExpiresAt)
{
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public int? AttemptCount { get; init; }
}

public sealed record FeedbackCsvHistoryItem(Guid ExportRequestId, string Mode, DateTimeOffset CreatedAtUtc,
    string RecordedState, int AttemptCount);

public sealed record FeedbackCsvHistoryPage(IReadOnlyList<FeedbackCsvHistoryItem> Items, bool HasOlder);

public sealed record FeedbackCsvHistoryRow(Guid ExportRequestId, string Mode, DateTimeOffset CreatedAtUtc,
    DateTimeOffset ExpiresAtUtc, SurveyFeedbackExportExecutionState State, int AttemptCount);

public sealed record FeedbackCsvGrantReceipt(Guid GrantId, DateTimeOffset ExpiresAt);

public sealed record FeedbackCsvGrantResponse(FeedbackCsvGrantReceipt Data, string RequestId);

public sealed record FeedbackCsvFile(byte[] Content, string SourceDigest);

public enum FeedbackExportFormat
{
    Csv,
    Json,
    Xlsx,
    Pdf
}

internal readonly record struct FeedbackExportCell(string Value, JsonValueKind Kind);

internal interface IFeedbackExportAttachment : IDisposable
{
    bool TryWriteRow(FeedbackExportCell[] cells, string[] authorizedValues);
    bool TryComplete();
}

public sealed record FeedbackCsvTarget(Guid Id, long VersionNo, bool ResultsStopped);

public sealed record FeedbackCsvSubmission(Guid Id, DateTimeOffset SubmittedAtUtc, long VersionNo);

public sealed record FeedbackCsvAnswer(
    Guid Id,
    Guid SubmissionId,
    Guid FieldId,
    string FieldKey,
    string Label,
    SurveyFieldType FieldType,
    string OptionsJson,
    string ValueJson,
    long VisibilityVersionNo,
    bool IsHidden,
    Guid? CompatibilityRootFieldId = null);

public sealed record FeedbackCsvSnapshot(
    long PresentationVersion,
    long EventSettingsVersion,
    long PresentationSettingsVersion,
    IReadOnlyList<FeedbackCsvTarget> Targets,
    IReadOnlyList<FeedbackCsvSubmission> Submissions,
    IReadOnlyList<FeedbackCsvAnswer> Answers)
{
    public WorkspaceSurveyExportScope? WorkspaceSurvey { get; init; }
}

public interface IFeedbackCsvRepository
{
    Task<T> ReadCurrentAuthorizationAsync<T>(Func<CancellationToken, Task<T>> read, CancellationToken cancellationToken) =>
        read(cancellationToken);

    Task<Result<FeedbackCsvSnapshot>> ReadVisibleAsync(
        PresentationFeedbackScope scope, int maximum, CancellationToken cancellationToken, string? versionRef = null);
    Task<Result<FeedbackCsvSnapshot>> ReadWorkspaceVisibleAsync(
        WorkspaceSurveyExportScope scope, int maximum, CancellationToken cancellationToken);

    Task<IReadOnlyList<FeedbackCsvHistoryRow>> ReadWorkspaceHistoryAsync(WorkspaceSurveyExportScope scope, Guid requesterId,
        IReadOnlyList<string> modes, int take, CancellationToken cancellationToken);

    Task<SurveyFeedbackExportRequest?> FindRequestAsync(
        Guid tenantId, Guid requesterId, Guid requestId, CancellationToken cancellationToken);

    Task<bool> IsLegacyRequestAsync(
        Guid tenantId, Guid requesterId, Guid requestId, CancellationToken cancellationToken);

    Task<SurveyFeedbackExportGrant?> FindGrantAsync(
        Guid tenantId, Guid requesterId, Guid exportRequestId, Guid grantId, CancellationToken cancellationToken);

    void AddRequest(SurveyFeedbackExportRequest request);

    void AddGrant(SurveyFeedbackExportGrant grant);
}
