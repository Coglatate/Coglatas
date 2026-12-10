using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Infrastructure.Persistence.SurveyFeedback;

/// <summary>
/// Qualifies claim retirement using the persisted checkpoint and its scoped
/// reservations. The request is locked before any reservation. A qualifying
/// claim cannot become current or deliverable again after the observation.
/// </summary>
public sealed class EfFeedbackExportCleanupInventory(AppDbContext dbContext, IClock clock)
    : IFeedbackExportCleanupInventory
{
    public async Task<IReadOnlyList<SurveyFeedbackExportArtifactManifest>> ReadRetiredClaimAsync(
        FeedbackExportExecutionKey key, Guid claimToken, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (claimToken == Guid.Empty || dbContext.ActiveTenantId != key.TenantId)
            return [];

        if (dbContext.Database.CurrentTransaction is not null || dbContext.ChangeTracker.HasChanges())
            throw new InvalidOperationException("Export cleanup requires an isolated unit of work.");

        await using var transaction = await dbContext.Database.BeginTransactionAsync(cancellationToken);
        var execution = await new EfFeedbackExportExecutionStore(dbContext, clock)
            .ReadForUpdateAsync(key, cancellationToken);
        if (execution is null || execution.ClaimToken == claimToken ||
            (execution.State == SurveyFeedbackExportExecutionState.Ready && execution.CompletedClaimToken == claimToken))
            return [];

        var artifacts = await new EfFeedbackExportReservationStore(dbContext, clock)
            .ReadForShareAsync(key, claimToken, cancellationToken);
        // Return the evidence only after successfully ending the transaction.
        await transaction.CommitAsync(cancellationToken);
        return artifacts;
    }
}
