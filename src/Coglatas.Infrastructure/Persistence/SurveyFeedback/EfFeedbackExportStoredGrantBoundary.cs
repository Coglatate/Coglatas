using System.Data.Common;
using System.Security.Cryptography;
using Coglatas.Application.Common;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.SurveyFeedback;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Infrastructure.Persistence.SurveyFeedback;

public sealed class EfFeedbackExportStoredGrantBoundary(AppDbContext dbContext, DbContextOptions<AppDbContext> options,
    ICurrentTenant currentTenant, ICurrentUser currentUser, IClock clock, IFeedbackExportWorkSource source, IAuditLogger audit)
    : IFeedbackExportStoredGrantBoundary
{
    private const string GrantOperation = "survey.feedback.stored.grant";
    private const string AuditAction = IFeedbackExportStoredGrantBoundary.IssuanceAuditAction;
    private static readonly TimeSpan GrantLifetime = TimeSpan.FromMinutes(5);

    public async Task<Result<FeedbackCsvGrantResponse>> IssueAsync(FeedbackExportExecutionKey key, string idempotencyKey,
        string receiptRequestId, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        if (!HasCurrentScope(key))
            return Unavailable();
        if (dbContext.Database.CurrentTransaction is not null || dbContext.ChangeTracker.HasChanges())
            throw new InvalidOperationException("Stored export grant issuance requires an isolated unit of work.");

        var input = await source.ReadAsync(key, token);
        if (!input.IsSuccess)
            return Unavailable();

        var intent = new CreateIdempotencyContext(key.TenantId, key.RequesterId, GrantOperation, idempotencyKey,
            Convert.ToHexString(SHA256.HashData(key.ExportRequestId.ToByteArray())),
            nameof(SurveyFeedbackExportStoredGrant), Guid.NewGuid());

        var coordinator = new EfCreateIdempotencyCoordinator(dbContext);
        IdempotentCreateResult<SurveyFeedbackExportStoredGrant> outcome;
        var commitStarted = false;
        FeedbackExportScope? stagedScope = null;
        try
        {
            outcome = await coordinator.ExecuteGuardedAsync(intent, async cancellation =>
            {
                var (ready, scope) = await ReadAuthorizedReadyAsync(key, cancellation) ?? throw new GrantUnavailableException();
                stagedScope = scope;
                var now = CurrentTime();
                var candidateExpiry = now.Add(GrantLifetime);
                var expiry = candidateExpiry < ready.ExpiresAtUtc ? candidateExpiry : ready.ExpiresAtUtc;
                var grant = SurveyFeedbackExportStoredGrant.TryIssue(intent.ResourceId, ready,
                    EfFeedbackExportStoredGrantQueries.ComputeManifestDigest(ready), receiptRequestId, now, expiry)
                    ?? throw new GrantUnavailableException();
                dbContext.Set<SurveyFeedbackExportStoredGrant>().Add(grant);
                await audit.LogAsync(new AuditLogEntry(key.RequesterId, AuditAction, nameof(SurveyFeedbackExportStoredGrant),
                    grant.Id, WorkspaceId: scope.WorkspaceId, ProjectId: scope.ProjectId, TenantId: key.TenantId), cancellation);
                if (dbContext.ChangeTracker.Entries<AuditLog>().Count(entry => entry.State == EntityState.Added &&
                    entry.Entity.TenantId == key.TenantId && entry.Entity.ActorUserId == key.RequesterId &&
                    entry.Entity is { Action: AuditAction, EntityType: nameof(SurveyFeedbackExportStoredGrant) } &&
                    entry.Entity.EntityId == grant.Id && entry.Entity.WorkspaceId == scope.WorkspaceId &&
                    entry.Entity.ProjectId == scope.ProjectId) != 1)
                    throw new InvalidOperationException("Expected one required stored export grant audit.");

                return grant;
            }, (id, cancellation) => EfFeedbackExportStoredGrantQueries.FindRowAsync(dbContext, key, id, cancellation),
                async (grant, cancellation) =>
                {
                    // The request remains locked during the audit write. Recheck
                    // source, authority and time after SaveChanges can no longer block.
                    if (!await IsCurrentAsync(key, grant, cancellation, stagedScope))
                        throw new GrantUnavailableException();
                    commitStarted = true;
                }, token);
        }
        catch (GrantUnavailableException)
        {
            return Unavailable();
        }
        catch (Exception exception) when (commitStarted && exception is DbException or TimeoutException or IOException)
        {
            // Never retry issuance here. Only return a receipt proven to exist
            // in a fresh connection without the original unit of work.
            token.ThrowIfCancellationRequested();
            await using var fresh = new AppDbContext(options, currentTenant);
            outcome = await new EfCreateIdempotencyCoordinator(fresh).ReadCommittedAsync(intent,
                (id, cancellation) => EfFeedbackExportStoredGrantQueries.FindRowAsync(fresh, key, id, cancellation), token);
            if (outcome.Value?.Id != intent.ResourceId)
                throw;
        }

        if (outcome.Disposition == IdempotentCreateDisposition.RequestMismatch)
            return Result<FeedbackCsvGrantResponse>.Failure(
                new ApplicationErrorDetail("IdempotencyConflict", "The key was already used for a different export operation."));

        if (outcome.Value is not { } persisted)
            return Unavailable();

        await using var transaction = await dbContext.Database.BeginTransactionAsync(token);
        var recorded = await EfFeedbackExportStoredGrantQueries.FindRowAsync(dbContext, key, persisted.Id, token);
        return recorded is not null && await IsCurrentAsync(key, recorded, token)
            ? Result<FeedbackCsvGrantResponse>.Success(new(
                new FeedbackCsvGrantReceipt(recorded.Id, recorded.ExpiresAtUtc), recorded.ReceiptRequestId))
            : Unavailable();
    }

    private async Task<bool> IsCurrentAsync(FeedbackExportExecutionKey key, SurveyFeedbackExportStoredGrant grant,
        CancellationToken token, FeedbackExportScope? expectedScope = null)
    {
        var current = await ReadAuthorizedReadyAsync(key, token);
        return current is { } authorized && (expectedScope is null || authorized.Scope == expectedScope) &&
            EfFeedbackExportStoredGrantQueries.Matches(
                EfFeedbackExportStoredGrantQueries.ToGrant(grant), authorized.Execution, CurrentTime());
    }

    private async Task<(SurveyFeedbackExportExecution Execution, FeedbackExportScope Scope)?> ReadAuthorizedReadyAsync(
        FeedbackExportExecutionKey key, CancellationToken token)
    {
        if (!HasCurrentScope(key))
            return null;

        var store = new EfFeedbackExportExecutionStore(dbContext, clock);
        SurveyFeedbackExportExecution? ready;
        try
        {
            ready = await store.ReadForUpdateAsync(key, token);
        }
        catch (FeedbackExportCheckpointInvalidException)
        {
            return null;
        }

        if (ready is not { State: SurveyFeedbackExportExecutionState.Ready, CompletedClaimToken: not null })
            return null;

        var authorized = await source.ReadAsync(key, token);
        if (!authorized.IsSuccess || authorized.Value is not { Request: var request, Scope: var scope } ||
            request.Id != key.ExportRequestId || request.TenantId != key.TenantId || request.RequesterId != key.RequesterId ||
            !scope.Matches(request) ||
            ready.PresentationId != request.PresentationId || ready.Mode != request.Mode || ready.ExpiresAtUtc != request.ExpiresAtUtc ||
            ready.WorkspaceSurveyPublicationId != request.WorkspaceSurveyPublicationId || ready.FormVersionId != request.FormVersionId ||
            !string.Equals(ready.SourceDigest, request.SourceDigest, StringComparison.Ordinal))
            return null;

        return (ready, scope);
    }

    private bool HasCurrentScope(FeedbackExportExecutionKey key) =>
        dbContext.ActiveTenantId == key.TenantId && currentUser.IsAuthenticated && currentUser.UserId == key.RequesterId;

    private DateTimeOffset CurrentTime()
    {
        var now = clock.UtcNow.ToUniversalTime();
        return new(now.Ticks - now.Ticks % 10, TimeSpan.Zero);
    }

    private static Result<FeedbackCsvGrantResponse> Unavailable() =>
        Result<FeedbackCsvGrantResponse>.Failure(new ApplicationErrorDetail("NotFound", "The export is no longer available."));

    private sealed class GrantUnavailableException : Exception;
}
