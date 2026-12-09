using Coglatas.Domain.Entities;

namespace Coglatas.Application.SurveyFeedback.Csv;

public sealed record FeedbackExportReservationReceipt(
    long ExecutionVersionNo, IReadOnlyList<SurveyFeedbackExportArtifactManifest> Artifacts);

/// <summary>
/// Inactive metadata ledger. A successful reservation is a prerequisite to
/// storage, not permission to render, write, or deliver. A worker must resolve
/// current authority and claim ownership separately. Readback of an old claim
/// is for recovery and cleanup only; it does not renew that claim.
/// </summary>
public interface IFeedbackExportReservationStore
{
    Task<FeedbackExportReservationReceipt?> TryReserveAsync(
        FeedbackExportExecutionKey key, long expectedVersion, Guid claimToken,
        IReadOnlyList<SurveyFeedbackExportArtifactManifest?> manifests, CancellationToken token);

    Task<IReadOnlyList<SurveyFeedbackExportArtifactManifest>> ReadAsync(
        FeedbackExportExecutionKey key, Guid claimToken, CancellationToken token);
}
