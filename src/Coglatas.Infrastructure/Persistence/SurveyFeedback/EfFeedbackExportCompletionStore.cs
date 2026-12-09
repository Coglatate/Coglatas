using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.SurveyFeedback;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Microsoft.EntityFrameworkCore;
using static Coglatas.Infrastructure.Persistence.Configurations.FeedbackExportExecutionColumns;

namespace Coglatas.Infrastructure.Persistence.SurveyFeedback;

/// <summary>
/// Inactive completion transaction. The reserved manifest is immutable and
/// selected from the persisted claim, never accepted from the caller. A
/// version fence holds the request write lock until bounded provider readback
/// and the completed-claim pointer commit. Revalidate current requester
/// authority and source around readback, and commit the audit in the same
/// transaction. The authority adapter must share the current scoped context.
/// No endpoint, scheduler or delivery is registered here.
/// </summary>
public sealed class EfFeedbackExportCompletionStore(
    AppDbContext dbContext, IClock clock, FeedbackExportArtifactStorage storage,
    IFeedbackExportCompletionAuthority authority) : IFeedbackExportCompletionStore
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


        var initialScope = await authority.ResolveCompletionAsync(key, current, token);
        if (initialScope is null || !MatchesScope(initialScope, current) || !current.OwnsClaim(claimToken, executions.CurrentTime()))
            return null;

        // The version fence is not committed until all four provider objects
        // have been read and verified. Any failure, expiry or cancellation
        // disposes the transaction and rolls back the fence.
        var verified = await storage.VerifyReservedAsync(current, claimToken, reservations, token);
        if (!verified.IsSuccess)
            return null;

        var finalScope = await authority.ResolveCompletionAsync(key, current, token);
        if (finalScope is null || !MatchesScope(finalScope, current) || !SameParent(initialScope, finalScope))
            return null;

        var ready = current.TryComplete(claimToken, executions.CurrentTime(), reservations);
        if (ready is null || !executions.IsCurrentScope(key) || dbContext.ChangeTracker.HasChanges())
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

        // Use a direct scoped audit insertion rather than the best-effort
        // audit logger: an audit failure must abort the Ready transition.
        // No response content, claim token, digest or storage key is recorded.
        var audit = new AuditLog
        {
            TenantId = key.TenantId,
            ActorUserId = key.RequesterId,
            Action = "SurveyFeedbackExportCompleted",
            EntityType = "SurveyFeedbackCsv",
            EntityId = key.ExportRequestId,
            WorkspaceId = finalScope.WorkspaceId,
            ProjectId = finalScope.ProjectId,
            Summary = "Background feedback export completed.",
            CreatedAt = ready.LastTransitionAtUtc
        };
        try
        {
            dbContext.AuditLogs.Add(audit);
            if (await dbContext.SaveChangesAsync(token) != 1)
                throw new InvalidOperationException("The export completion audit was not persisted.");

            // The SQL transaction does not serialize all independent
            // authorization changes. Repeat the current decision after the
            // audit write, and require a separate current delivery decision.
            var commitScope = await authority.ResolveCompletionAsync(key, current, token);
            if (commitScope is null || !MatchesScope(commitScope, current) || !SameParent(finalScope, commitScope) ||
                !executions.IsCurrentScope(key) || !current.OwnsClaim(claimToken, executions.CurrentTime()))
                return null;

            token.ThrowIfCancellationRequested();
            await transaction.CommitAsync(token);
            return ready;
        }
        finally
        {
            dbContext.Entry(audit).State = EntityState.Detached;
        }
    }

    private static bool MatchesScope(PresentationFeedbackScope scope, SurveyFeedbackExportExecution current) =>
        !scope.ResultsStopped && scope.TenantId == current.TenantId &&
        scope.Id == current.PresentationId && scope.EventId != Guid.Empty &&
        scope.WorkspaceId != Guid.Empty && scope.ProjectId != Guid.Empty;

    private static bool SameParent(PresentationFeedbackScope before, PresentationFeedbackScope after) =>
        before.EventId == after.EventId && before.WorkspaceId == after.WorkspaceId &&
        before.ProjectId == after.ProjectId;
}
