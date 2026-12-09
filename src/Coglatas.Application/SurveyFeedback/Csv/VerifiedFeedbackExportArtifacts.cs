using Coglatas.Domain.Entities;

namespace Coglatas.Application.SurveyFeedback.Csv;

/// <summary>
/// Immutable readback evidence issued by the artifact storage boundary after
/// checking every reserved artifact's exact length and SHA-256 digest. This is
/// not a delivery grant or evidence that a claim still owns the persisted lease.
/// </summary>
public sealed class VerifiedFeedbackExportArtifacts
{
    internal VerifiedFeedbackExportArtifacts(SurveyFeedbackExportExecution execution, Guid claimToken,
        IReadOnlyList<SurveyFeedbackExportArtifactManifest> artifacts)
    {
        Key = new FeedbackExportExecutionKey(execution.TenantId, execution.RequesterId, execution.ExportRequestId);
        ClaimToken = claimToken;
        Artifacts = Array.AsReadOnly(artifacts.ToArray());
    }

    public FeedbackExportExecutionKey Key { get; }
    public Guid ClaimToken { get; }
    public IReadOnlyList<SurveyFeedbackExportArtifactManifest> Artifacts { get; }
}
