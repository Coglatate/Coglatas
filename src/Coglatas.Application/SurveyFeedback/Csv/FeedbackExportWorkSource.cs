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
    PresentationFeedbackScope Scope,
    FeedbackCsvSnapshot Snapshot,
    AuthorizationContext Context);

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
