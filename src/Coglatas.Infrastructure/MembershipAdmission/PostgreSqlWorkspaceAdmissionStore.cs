using System.Data;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Domain.MembershipAdmission;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Infrastructure.MembershipAdmission;

/// <summary>
/// Unwired PostgreSQL persistence candidate. Each operation owns a fresh context
/// and transaction. Scope is an input, not proof of authorization. Do not expose
/// this store through an API until current actor/eligibility checks, credential
/// verification, production foreign keys, audit and membership provisioning are
/// qualified. This store changes only link and request records.
/// </summary>
public sealed class PostgreSqlWorkspaceAdmissionStore<TContext>(
    IDbContextFactory<TContext> contextFactory, IClock clock) where TContext : DbContext
{
    public async Task AddIssuedLinkAsync(WorkspaceAdmissionLink link, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(link);
        if (link.VersionNo != 1 || link.SubmittedRequestCount != 0 || link.RevokedAtUtc.HasValue)
            throw new InvalidOperationException("Only a newly issued link can be inserted.");

        await using var db = await contextFactory.CreateDbContextAsync(cancellationToken);
        db.Set<WorkspaceAdmissionLink>().Add(link);
        await db.SaveChangesAsync(cancellationToken);
    }

    public async Task<WorkspaceAdmissionRequest?> TrySubmitAsync(WorkspaceAdmissionScope scope,
        Guid linkId, Guid requestId, Guid applicantUserId, long expectedLinkVersionNo,
        CancellationToken cancellationToken = default)
    {
        await using var db = await contextFactory.CreateDbContextAsync(cancellationToken);
        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted, cancellationToken);
        var link = await LockLinkAsync(db, scope, linkId, cancellationToken);
        if (link is null)
            return null;

        var requests = db.Set<WorkspaceAdmissionRequest>();
        var duplicate = await requests.AnyAsync(item =>
            item.TenantId == scope.TenantId && item.WorkspaceId == scope.WorkspaceId &&
            item.LinkId == linkId && (item.Id == requestId || item.ApplicantUserId == applicantUserId),
            cancellationToken);
        if (duplicate)
            return null;

        WorkspaceAdmissionRequest request;
        try
        {
            // Read time after obtaining the lock; a waiting operation may expire.
            request = link.Submit(scope, requestId, applicantUserId, expectedLinkVersionNo, clock.UtcNow);
        }
        catch (InvalidOperationException)
        {
            return null;
        }

        requests.Add(request);
        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return request;
    }

    public async Task<bool> TryReviewAsync(WorkspaceAdmissionScope scope, Guid linkId, Guid requestId,
        Guid reviewerUserId, bool approve, long expectedRequestVersionNo, long expectedLinkVersionNo,
        CancellationToken cancellationToken = default)
    {
        await using var db = await contextFactory.CreateDbContextAsync(cancellationToken);
        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted, cancellationToken);
        var link = await LockLinkAsync(db, scope, linkId, cancellationToken);
        if (link is null)
            return false;

        var request = await db.Set<WorkspaceAdmissionRequest>().AsTracking().SingleOrDefaultAsync(item =>
            item.TenantId == scope.TenantId && item.WorkspaceId == scope.WorkspaceId &&
            item.LinkId == linkId && item.Id == requestId, cancellationToken);
        if (request is null)
            return false;

        try
        {
            request.Review(link, scope, reviewerUserId, approve, expectedRequestVersionNo,
                expectedLinkVersionNo, clock.UtcNow);
        }
        catch (InvalidOperationException)
        {
            return false;
        }

        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return true;
    }

    public async Task<bool> TryRevokeAsync(WorkspaceAdmissionScope scope, Guid linkId,
        Guid actorUserId, long expectedLinkVersionNo, CancellationToken cancellationToken = default)
    {
        await using var db = await contextFactory.CreateDbContextAsync(cancellationToken);
        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted, cancellationToken);
        var link = await LockLinkAsync(db, scope, linkId, cancellationToken);
        if (link is null)
            return false;

        try
        {
            link.Revoke(new WorkspaceAdmissionRevocation(scope, actorUserId, expectedLinkVersionNo, clock.UtcNow));
        }
        catch (InvalidOperationException)
        {
            return false;
        }

        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return true;
    }

    internal static async Task<WorkspaceAdmissionLink?> LockLinkAsync(TContext db,
        WorkspaceAdmissionScope scope, Guid linkId, CancellationToken cancellationToken)
    {
        // All three writes take the same scoped row lock in the same order.
        // Scope predicates are bound as SQL parameters, not interpolated text.
        var rows = await db.Set<WorkspaceAdmissionLink>().FromSqlInterpolated($"""
            SELECT * FROM workspace_admission_links
            WHERE "TenantId" = {scope.TenantId} AND "WorkspaceId" = {scope.WorkspaceId} AND "Id" = {linkId}
            FOR UPDATE
            """).AsTracking().ToListAsync(cancellationToken);
        return rows.SingleOrDefault();
    }
}
