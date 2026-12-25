using Coglatas.Application.Common;
using Coglatas.Application.Security.Redaction;
using Coglatas.Domain.Entities;

namespace Coglatas.Application.SurveyFeedback.Csv;

/// <summary>
/// A detached, freshly authorized projection of the original export request.
/// This value is neither a persisted authority grant nor permission to deliver.
/// </summary>
public sealed record FeedbackExportWorkInput(
    SurveyFeedbackExportRequest Request,
    FeedbackExportScope Scope,
    FeedbackCsvSnapshot Snapshot,
    AuthorizationContext Context);

public sealed record WorkspaceSurveyExportScope(Guid TenantId, Guid WorkspaceId, Guid PublicationId, Guid FormId, Guid VersionId);

public sealed record FeedbackExportScope
{
    private FeedbackExportScope() { }

    public PresentationFeedbackScope? Presentation { get; private init; }
    private WorkspaceSurveyExportScope? WorkspaceSurvey { get; init; }
    public Guid? TenantId => Presentation?.TenantId ?? WorkspaceSurvey?.TenantId;
    public Guid WorkspaceId => Presentation?.WorkspaceId ?? WorkspaceSurvey!.WorkspaceId;
    public Guid? ProjectId => Presentation?.ProjectId;

    public static implicit operator FeedbackExportScope(PresentationFeedbackScope scope) => new() { Presentation = scope };

    public static FeedbackExportScope ForWorkspaceSurvey(WorkspaceSurveyExportScope scope) => new() { WorkspaceSurvey = scope };

    public bool Matches(SurveyFeedbackExportRequest request) =>
        request.HasValidSource && (Presentation is { ResultsStopped: false } presentation
            ? presentation.TenantId == request.TenantId && presentation.Id == request.PresentationId
            : WorkspaceSurvey is { } workspace && workspace.TenantId == request.TenantId &&
              workspace.PublicationId == request.WorkspaceSurveyPublicationId &&
              workspace.FormId == request.FormDefinitionId && workspace.VersionId == request.FormVersionId);

    public bool Matches(SurveyFeedbackExportExecution execution) =>
        Presentation is { ResultsStopped: false } presentation
            ? presentation.TenantId == execution.TenantId && presentation.Id == execution.PresentationId
            : WorkspaceSurvey is { } workspace && workspace.TenantId == execution.TenantId &&
              workspace.PublicationId == execution.WorkspaceSurveyPublicationId && workspace.VersionId == execution.FormVersionId;
}

/// <summary>
/// Resolves the exact requester, current authority, immutable column selection
/// and canonical source fingerprint on every call. Implementations must fail
/// closed if that authority or fingerprint cannot be established. The existing
/// FeedbackCsvService implementation requires a real current user session;
/// it does not impersonate a requester in a background scope.
/// </summary>
public interface IFeedbackExportWorkSource
{
    Task<Result<FeedbackExportWorkInput>> ReadAsync(FeedbackExportExecutionKey key, CancellationToken token);
}
