using Coglatas.Application.Common;
using Coglatas.Domain.Entities;

namespace Coglatas.Application.SurveyFeedback.Csv;

/// <summary>
/// Reads the immutable reservations for one claim after proving that this
/// claim has been permanently retired. A current claim with an expired lease
/// remains ineligible until the checkpoint replaces or clears the claim.
/// </summary>
public interface IFeedbackExportCleanupInventory
{
    Task<IReadOnlyList<SurveyFeedbackExportArtifactManifest>> ReadRetiredClaimAsync(
        FeedbackExportExecutionKey key, Guid claimToken, CancellationToken cancellationToken);
}

/// <summary>
/// A provider must durably prevent subsequent writes by the claim before it
/// removes bytes, serialize against existing writers, and reconcile retries.
/// This contract does not support ordinary file storage deletion as a fallback.
/// </summary>
public interface IFeedbackExportClaimStorage
{
    Task<Result> SealAndDeleteAsync(FeedbackExportExecutionKey key, Guid claimToken,
        IReadOnlyList<SurveyFeedbackExportArtifactManifest> artifacts, CancellationToken cancellationToken);
}

/// <summary>
/// Inactive, explicit reconciliation of one claim. Reservation and
/// completion metadata are always retained for restart and replay.
/// </summary>
public sealed class FeedbackExportClaimCleanup(IFeedbackExportCleanupInventory inventory,
    IFeedbackExportClaimStorage storage)
{
    public async Task<Result> ReconcileAsync(FeedbackExportExecutionKey key,
        Guid claimToken, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var artifacts = await inventory.ReadRetiredClaimAsync(key, claimToken, cancellationToken);
        cancellationToken.ThrowIfCancellationRequested();
        return artifacts.Count == 0
            ? Result.Success()
            : await storage.SealAndDeleteAsync(key, claimToken, artifacts, cancellationToken);
    }
}
