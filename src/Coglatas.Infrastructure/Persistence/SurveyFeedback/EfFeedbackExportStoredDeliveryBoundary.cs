using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.SurveyFeedback;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Infrastructure.Persistence.SurveyFeedback;

/// <summary>
/// Commits a delivery audit under the request lock. Current-session authority
/// is observed inside that transaction but does not lock session or source rows.
/// </summary>
public sealed class EfFeedbackExportStoredDeliveryBoundary(
    AppDbContext dbContext, IClock clock, ICurrentUser currentUser,
    IFeedbackExportWorkSource source, IAuditLogger audit) : IFeedbackExportStoredDeliveryBoundary
{
    public async Task<FeedbackExportStoredGrant?> FindGrantAsync(
        FeedbackExportExecutionKey key, Guid grantId, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        if (!IsCurrentRequester(key))
            return null;

        var grant = await EfFeedbackExportStoredGrantQueries.FindAsync(dbContext, key, grantId, token);
        if (grant is null)
            return null;

        try
        {
            var execution = await new EfFeedbackExportExecutionStore(dbContext, clock).ReadAsync(key, token);
            return execution is not null && EfFeedbackExportStoredGrantQueries.Matches(grant, execution, clock.UtcNow)
                ? grant
                : null;
        }
        catch (FeedbackExportCheckpointInvalidException)
        {
            return null;
        }
    }

    public async Task<bool> TryRecordAuthorizationAsync(FeedbackExportStoredGrant grant, long readyVersion,
        FeedbackExportScope scope, SurveyFeedbackExportArtifactFormat format, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        var key = grant.Key;
        var action = format switch
        {
            SurveyFeedbackExportArtifactFormat.Csv => "SurveyFeedbackCsvDeliveryAuthorized",
            SurveyFeedbackExportArtifactFormat.Json => "SurveyFeedbackJsonDeliveryAuthorized",
            SurveyFeedbackExportArtifactFormat.Xlsx => "SurveyFeedbackXlsxDeliveryAuthorized",
            SurveyFeedbackExportArtifactFormat.Pdf => "SurveyFeedbackPdfDeliveryAuthorized",
            _ => null
        };
        if (action is null || !IsCurrentRequester(key))
            return false;

        if (dbContext.Database.CurrentTransaction is not null || dbContext.ChangeTracker.HasChanges())
            throw new InvalidOperationException("Stored export delivery requires an isolated unit of work.");

        await using var transaction = await dbContext.Database.BeginTransactionAsync(token);
        SurveyFeedbackExportExecution? execution;
        try
        {
            execution = await new EfFeedbackExportExecutionStore(dbContext, clock).ReadForUpdateAsync(key, token);
        }
        catch (FeedbackExportCheckpointInvalidException)
        {
            return false;
        }

        if (execution is null || execution.VersionNo != readyVersion || !scope.Matches(execution))
            return false;

        var persisted = await EfFeedbackExportStoredGrantQueries.FindAsync(dbContext, key, grant.Id, token);
        if (persisted != grant || !EfFeedbackExportStoredGrantQueries.Matches(grant, execution, clock.UtcNow) ||
            !await HasCurrentAuthorityAsync(execution, key, scope, token))
            return false;

        try
        {
            if (!EfFeedbackExportStoredGrantQueries.Matches(grant, execution, clock.UtcNow))
                return false;

            await audit.LogAsync(new AuditLogEntry(key.RequesterId, action, "SurveyFeedbackCsv", grant.Id,
                WorkspaceId: scope.WorkspaceId, ProjectId: scope.ProjectId, TenantId: key.TenantId), token);
            if (dbContext.ChangeTracker.Entries<AuditLog>().Count(entry => entry.State == EntityState.Added &&
                entry.Entity.TenantId == key.TenantId && entry.Entity.ActorUserId == key.RequesterId &&
                entry.Entity.Action == action && entry.Entity.EntityType == "SurveyFeedbackCsv" &&
                entry.Entity.EntityId == grant.Id && entry.Entity.WorkspaceId == scope.WorkspaceId &&
                entry.Entity.ProjectId == scope.ProjectId) != 1)
                throw new InvalidOperationException("Expected one required stored export delivery audit.");

            await dbContext.SaveChangesAsync(acceptAllChangesOnSuccess: false, token);
            if (!await HasCurrentAuthorityAsync(execution, key, scope, token) ||
                !EfFeedbackExportStoredGrantQueries.Matches(grant, execution, clock.UtcNow))
                return false;

            await transaction.CommitAsync(token);
            return true;
        }
        finally
        {
            foreach (var entry in dbContext.ChangeTracker.Entries<AuditLog>()
                .Where(entry => entry.State == EntityState.Added).ToArray())
                entry.State = EntityState.Detached;
        }
    }

    private bool IsCurrentRequester(FeedbackExportExecutionKey key) =>
        key.TenantId != Guid.Empty && key.RequesterId != Guid.Empty && key.ExportRequestId != Guid.Empty &&
        dbContext.ActiveTenantId == key.TenantId && currentUser.IsAuthenticated &&
        currentUser.UserId == key.RequesterId;

    private async Task<bool> HasCurrentAuthorityAsync(SurveyFeedbackExportExecution execution,
        FeedbackExportExecutionKey key, FeedbackExportScope scope, CancellationToken token)
    {
        var input = await source.ReadAsync(key, token);
        return input is { IsSuccess: true, Value: { } current } && current.Scope == scope &&
            current.Request.Id == key.ExportRequestId && current.Request.TenantId == key.TenantId &&
            current.Request.RequesterId == key.RequesterId && current.Request.PresentationId == execution.PresentationId &&
            current.Request.WorkspaceSurveyPublicationId == execution.WorkspaceSurveyPublicationId &&
            current.Request.FormVersionId == execution.FormVersionId &&
            current.Request.Mode == execution.Mode && current.Request.ExpiresAtUtc == execution.ExpiresAtUtc &&
            string.Equals(current.Request.SourceDigest, execution.SourceDigest, StringComparison.Ordinal);
    }
}
