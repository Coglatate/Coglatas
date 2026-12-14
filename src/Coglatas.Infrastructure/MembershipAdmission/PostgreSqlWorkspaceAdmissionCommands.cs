using System.Data;
using System.Text.Json.Serialization;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.MembershipAdmission;
using Coglatas.Domain.MembershipAdmission;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Infrastructure.MembershipAdmission;

/// <summary>Immutable hash-only mapping; never a public list or response model.</summary>
internal sealed class WorkspaceAdmissionStoredCredential(Guid tenantId, Guid workspaceId, Guid linkId, string tokenHash)
{
    public Guid TenantId { get; private init; } = tenantId;
    public Guid WorkspaceId { get; private init; } = workspaceId;
    public Guid LinkId { get; private init; } = linkId;

    [JsonIgnore]
    public string TokenHash { get; private init; } = tokenHash;

    public override string ToString() => nameof(WorkspaceAdmissionStoredCredential);
}

/// <summary>
/// Adapter contract: read and lock current authoritative facts in this exact
/// context and transaction, in a qualified lock order. Missing verified
/// identity or authority must return null/denial. No production adapter exists.
/// </summary>
public interface IWorkspaceAdmissionTransactionAuthority<in TContext> where TContext : DbContext
{
    Task<WorkspaceAdmissionAuthoritySnapshot?> ReadLockedAsync(TContext db, WorkspaceAdmissionActor actor,
        Guid workspaceId, CancellationToken cancellationToken);
}

/// <summary>
/// Integrated isolated PostgreSQL command path for issuance, applicant
/// submission and revocation. Not registered in runtime DI or AppDbContext. No membership
/// writes or external transport. The adapter is not a client-trust boundary.
/// </summary>
public sealed class PostgreSqlWorkspaceAdmissionCommands<TContext>(
    IDbContextFactory<TContext> contextFactory, IClock clock,
    IWorkspaceAdmissionTransactionAuthority<TContext> authority) : IWorkspaceAdmissionCommandStore
    where TContext : DbContext
{
    public async Task<WorkspaceAdmissionLink?> TryIssueAsync(WorkspaceAdmissionActor actor, Guid workspaceId,
        int requestLimit, int validForDays, string credentialHash, CancellationToken cancellationToken)
    {
        if (workspaceId == Guid.Empty || actor.TenantId == Guid.Empty ||
            actor.UserId == Guid.Empty || actor.SessionId == Guid.Empty ||
            requestLimit is < 1 or > WorkspaceAdmissionLink.MaximumRequestCount ||
            validForDays < 1 || validForDays > WorkspaceAdmissionLink.MaximumLifetime.TotalDays ||
            !WorkspaceAdmissionCredentials.IsCanonicalHash(credentialHash))
            return null;

        await using var db = await contextFactory.CreateDbContextAsync(cancellationToken);
        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted, cancellationToken);
        var facts = await authority.ReadLockedAsync(db, actor, workspaceId, cancellationToken);
        if (!WorkspaceAdmissionAuthorityPolicy.Allows(actor, workspaceId, WorkspaceAdmissionOperation.Issue, facts))
            return null;

        var now = clock.UtcNow;
        var scope = new WorkspaceAdmissionScope(actor.TenantId, workspaceId);
        var link = WorkspaceAdmissionLink.Issue(Guid.NewGuid(), scope, actor.UserId,
            requestLimit, now, now.AddDays(validForDays));
        db.Set<WorkspaceAdmissionLink>().Add(link);
        db.Set<WorkspaceAdmissionStoredCredential>().Add(new WorkspaceAdmissionStoredCredential(
            scope.TenantId, scope.WorkspaceId, link.Id, credentialHash));
        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return link;
    }

    public async Task<WorkspaceAdmissionRequest?> TrySubmitAsync(WorkspaceAdmissionActor actor,
        string credentialHash, CancellationToken cancellationToken)
    {
        if (actor.TenantId == Guid.Empty || actor.UserId == Guid.Empty || actor.SessionId == Guid.Empty ||
            !WorkspaceAdmissionCredentials.IsCanonicalHash(credentialHash))
            return null;

        await using var db = await contextFactory.CreateDbContextAsync(cancellationToken);
        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted, cancellationToken);
        var mapping = await db.Set<WorkspaceAdmissionStoredCredential>().AsNoTracking()
            .SingleOrDefaultAsync(item => item.TenantId == actor.TenantId && item.TokenHash == credentialHash,
                cancellationToken);
        if (mapping is null)
            return null;

        var scope = new WorkspaceAdmissionScope(mapping.TenantId, mapping.WorkspaceId);
        var link = await PostgreSqlWorkspaceAdmissionStore<TContext>.LockLinkAsync(db, scope, mapping.LinkId, cancellationToken);
        if (link is null)
            return null;

        var facts = await authority.ReadLockedAsync(db, actor, scope.WorkspaceId, cancellationToken);
        if (!WorkspaceAdmissionAuthorityPolicy.Allows(actor, scope.WorkspaceId, WorkspaceAdmissionOperation.Submit, facts))
            return null;

        var requests = db.Set<WorkspaceAdmissionRequest>();
        if (await requests.AnyAsync(item => item.TenantId == scope.TenantId && item.WorkspaceId == scope.WorkspaceId &&
                item.LinkId == link.Id && item.ApplicantUserId == actor.UserId, cancellationToken))
            return null;

        WorkspaceAdmissionRequest request;
        try
        {
            // Applicant commands do not carry a client-supplied link version.
            // Use the authoritative locked version and the current clock.
            request = link.Submit(scope, Guid.NewGuid(), actor.UserId, link.VersionNo, clock.UtcNow);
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

    public async Task<bool> TryRevokeAsync(WorkspaceAdmissionActor actor, Guid workspaceId, Guid linkId,
        long expectedLinkVersionNo, CancellationToken cancellationToken)
    {
        if (workspaceId == Guid.Empty || linkId == Guid.Empty || actor.TenantId == Guid.Empty ||
            actor.UserId == Guid.Empty || actor.SessionId == Guid.Empty || expectedLinkVersionNo < 1)
            return false;

        await using var db = await contextFactory.CreateDbContextAsync(cancellationToken);
        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted, cancellationToken);
        var scope = new WorkspaceAdmissionScope(actor.TenantId, workspaceId);
        var link = await PostgreSqlWorkspaceAdmissionStore<TContext>.LockLinkAsync(db, scope, linkId, cancellationToken);
        if (link is null)
            return false;

        var facts = await authority.ReadLockedAsync(db, actor, workspaceId, cancellationToken);
        if (!WorkspaceAdmissionAuthorityPolicy.Allows(actor, workspaceId, WorkspaceAdmissionOperation.Revoke, facts))
            return false;

        try
        {
            link.Revoke(scope, actor.UserId, expectedLinkVersionNo, clock.UtcNow);
        }
        catch (InvalidOperationException)
        {
            return false;
        }

        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return true;
    }
}
