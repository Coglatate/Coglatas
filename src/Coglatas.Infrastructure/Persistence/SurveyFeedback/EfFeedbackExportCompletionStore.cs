using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Microsoft.EntityFrameworkCore;
using static Coglatas.Infrastructure.Persistence.Configurations.FeedbackExportExecutionColumns;

namespace Coglatas.Infrastructure.Persistence.SurveyFeedback;

/// <summary>
/// Inactive completion transaction. The reserved manifest is immutable and
/// selected from the persisted claim, never accepted from the caller. A
/// version fence holds the request write lock until bounded provider readback
/// and the completed-claim pointer commit. Current business authorization is
/// the worker's responsibility; no endpoint or worker is registered here.
/// </summary>
public sealed class EfFeedbackExportCompletionStore(
    AppDbContext dbContext, IClock clock, FeedbackExportArtifactStorage storage) : IFeedbackExportCompletionStore
{
    public async Task<SurveyFeedbackExportExecution?> TryCompleteAsync(FeedbackExportExecutionKey key,
        long expectedVersion, Guid claimToken, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        var executions = new EfFeedbackExportExecutionStore(dbContext, clock);
        if (!executions.IsCurrentScope(key) || claimToken == Guid.Empty || expectedVersion < 1)
            return null;

        if (dbContext.Database.CurrentTransaction is not null || dbContext.ChangeTracker.HasChanges())
            throw new InvalidOperationException("Export completion requires an isolated unit of work.");

        await using var transaction = await dbContext.Database.BeginTransactionAsync(token);
        var current = await executions.ReadAsync(key, token);
        var now = executions.CurrentTime();
        if (current is null || current.VersionNo != expectedVersion || !current.OwnsClaim(claimToken, now))
            return null;

        var reservations = await new EfFeedbackExportReservationStore(dbContext, clock).ReadAsync(key, claimToken, token);
        if (current.TryComplete(claimToken, now, reservations) is null)
            return null;

        var nextVersion = checked(expectedVersion + 1);
        var fenced = await executions.Scoped(key).Where(row =>
                EF.Property<long?>(row, VersionColumn) == expectedVersion &&
                EF.Property<int?>(row, StateColumn) == (int)SurveyFeedbackExportExecutionState.Building &&
                EF.Property<Guid?>(row, ClaimColumn) == claimToken &&
                EF.Property<Guid?>(row, CompletedColumn) == null &&
                EF.Property<DateTimeOffset?>(row, LeaseColumn) > now && row.ExpiresAtUtc > now &&
                row.SourceDigest == current.SourceDigest && row.Mode == current.Mode &&
                row.PresentationId == current.PresentationId)
            .ExecuteUpdateAsync(setters => setters
                .SetProperty(row => EF.Property<long?>(row, VersionColumn), nextVersion), token);
        if (fenced != 1 || !current.OwnsClaim(claimToken, executions.CurrentTime()))
            return null;

        // The version fence is not committed until all four provider objects
        // have been read and verified. Any failure, expiry or cancellation
        // disposes the transaction and rolls back the fence.
        var verified = await storage.VerifyReservedAsync(current, claimToken, reservations, token);
        if (!verified.IsSuccess)
            return null;

        var ready = current.TryComplete(claimToken, executions.CurrentTime(), reservations);
        if (ready is null || !executions.IsCurrentScope(key))
            return null;

        var affected = await executions.Scoped(key).Where(row =>
                EF.Property<long?>(row, VersionColumn) == nextVersion &&
                EF.Property<Guid?>(row, ClaimColumn) == claimToken &&
                EF.Property<int?>(row, StateColumn) == (int)SurveyFeedbackExportExecutionState.Building &&
                EF.Property<Guid?>(row, CompletedColumn) == null)
            .ExecuteUpdateAsync(setters => setters
                .SetProperty(row => EF.Property<int?>(row, StateColumn), (int?)ready.State)
                .SetProperty(row => EF.Property<Guid?>(row, ClaimColumn), ready.ClaimToken)
                .SetProperty(row => EF.Property<DateTimeOffset?>(row, LeaseColumn), ready.ClaimExpiresAtUtc)
                .SetProperty(row => EF.Property<Guid?>(row, CompletedColumn), ready.CompletedClaimToken)
                .SetProperty(row => EF.Property<DateTimeOffset?>(row, TransitionColumn), ready.LastTransitionAtUtc), token);
        if (affected != 1 || !current.OwnsClaim(claimToken, executions.CurrentTime()))
            return null;

        token.ThrowIfCancellationRequested();
        await transaction.CommitAsync(token);
        return ready;
    }
}
