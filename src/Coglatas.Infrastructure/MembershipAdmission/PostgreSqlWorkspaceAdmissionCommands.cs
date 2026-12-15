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
/// Current applicant facts at review time, without requiring the applicant
/// to be online. No client assertion can supply these facts.
/// </summary>
public sealed record WorkspaceAdmissionApplicantSnapshot(Guid TenantId, Guid WorkspaceId, Guid ApplicantUserId,
    bool ActiveAccount, bool ActiveTenantIdentity, bool VerifiedIdentity, bool HasWorkspaceMembership)
{
    public bool AllowsApproval(WorkspaceAdmissionScope scope, Guid applicantUserId) =>
        TenantId == scope.TenantId && WorkspaceId == scope.WorkspaceId && ApplicantUserId == applicantUserId &&
        ActiveAccount && ActiveTenantIdentity && VerifiedIdentity && !HasWorkspaceMembership;
}

/// <summary>
/// Adapter contract: read and lock current authoritative facts in this exact
/// context and transaction, in a qualified lock order. Missing verified
/// identity or authority must return null/denial. No production adapter exists.
/// </summary>
public interface IWorkspaceAdmissionTransactionAuthority<in TContext> where TContext : DbContext
{
    /// <summary>
    /// Before an approval takes any shared Workspace lock, acquire all
    /// involved identity locks and the existing exclusive Workspace write fence.
    /// The caller still reads and checks current facts afterwards.
    /// </summary>
    Task<bool> PrepareApprovalLocksAsync(TContext db, WorkspaceAdmissionActor actor,
        WorkspaceAdmissionScope scope, IReadOnlyList<Guid> applicantUserIds, CancellationToken cancellationToken);

    Task<WorkspaceAdmissionAuthoritySnapshot?> ReadLockedAsync(TContext db, WorkspaceAdmissionActor actor,
        Guid workspaceId, CancellationToken cancellationToken);

    Task<WorkspaceAdmissionApplicantSnapshot?> ReadApplicantLockedAsync(TContext db,
        WorkspaceAdmissionScope scope, Guid applicantUserId, CancellationToken cancellationToken);
}

/// <summary>
/// Required transactional effects of a validated review. A successful stage
/// must not save, commit, open another transaction, or dispatch external work.
/// A false/exception requires disposal of the whole caller transaction.
/// </summary>
public interface IWorkspaceAdmissionReviewEffects<in TContext> where TContext : DbContext
{
    Task<bool> StageAsync(TContext db, WorkspaceAdmissionActor actor, WorkspaceAdmissionScope scope,
        IReadOnlyList<WorkspaceAdmissionRequest> reviewedRequests, bool approve, CancellationToken cancellationToken);
}

/// <summary>
/// Integrated isolated PostgreSQL command path. Review requires explicit
/// transaction-local effects; no production registration or transport exists.
/// </summary>
public sealed class PostgreSqlWorkspaceAdmissionCommands<TContext>(
    IDbContextFactory<TContext> contextFactory, IClock clock,
    IWorkspaceAdmissionTransactionAuthority<TContext> authority,
    IWorkspaceAdmissionReviewEffects<TContext> reviewEffects) : IWorkspaceAdmissionCommandStore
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
            link.Revoke(new WorkspaceAdmissionRevocation(scope, actor.UserId, expectedLinkVersionNo, clock.UtcNow));
        }
        catch (InvalidOperationException)
        {
            return false;
        }

        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return true;
    }

    public async Task<bool> TryReviewBatchAsync(WorkspaceAdmissionActor actor, Guid workspaceId, bool approve,
        IReadOnlyList<WorkspaceAdmissionReviewItem> items, CancellationToken cancellationToken)
    {
        if (workspaceId == Guid.Empty || actor.TenantId == Guid.Empty ||
            actor.UserId == Guid.Empty || actor.SessionId == Guid.Empty ||
            !WorkspaceAdmissionReviewBatch.IsValid(items))
            return false;

        await using var db = await contextFactory.CreateDbContextAsync(cancellationToken);
        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted, cancellationToken);
        var scope = new WorkspaceAdmissionScope(actor.TenantId, workspaceId);
        var links = new Dictionary<Guid, WorkspaceAdmissionLink>();

        // All link locks precede authority reads. Stable link order prevents
        // opposite selection order from creating a link/link deadlock.
        foreach (var linkId in items.Select(item => item.LinkId).Distinct().Order())
        {
            var link = await PostgreSqlWorkspaceAdmissionStore<TContext>.LockLinkAsync(
                db, scope, linkId, cancellationToken);
            if (link is null)
                return false;

            links.Add(linkId, link);
        }

        // Resolve only the scoped rows needed to identify all participants
        // under the existing link locks. No data is returned before authority.
        var requests = new List<(WorkspaceAdmissionReviewItem Item, WorkspaceAdmissionRequest Request)>(items.Count);
        foreach (var item in items)
        {
            var request = await db.Set<WorkspaceAdmissionRequest>().AsTracking().SingleOrDefaultAsync(row =>
                row.TenantId == scope.TenantId && row.WorkspaceId == scope.WorkspaceId &&
                row.LinkId == item.LinkId && row.Id == item.RequestId, cancellationToken);
            if (request is null || request.ApplicantUserId == actor.UserId)
                return false;

            requests.Add((item, request));
        }

        var applicantIds = requests.Select(row => row.Request.ApplicantUserId).Distinct().Order().ToArray();
        if (approve && (applicantIds.Length != requests.Count ||
            !await authority.PrepareApprovalLocksAsync(db, actor, scope, applicantIds, cancellationToken)))
            return false;

        var facts = await authority.ReadLockedAsync(db, actor, workspaceId, cancellationToken);
        if (!WorkspaceAdmissionAuthorityPolicy.Allows(actor, workspaceId, WorkspaceAdmissionOperation.Review, facts))
            return false;

        if (approve)
        {
            foreach (var applicantId in applicantIds)
            {
                var applicant = await authority.ReadApplicantLockedAsync(db, scope, applicantId, cancellationToken);
                if (applicant is null || !applicant.AllowsApproval(scope, applicantId))
                    return false;
            }
        }

        // Capture time only after the required locks and reads. No changes
        // are saved if any item fails. Context disposal drops staged state.
        var now = clock.UtcNow;
        foreach (var (item, request) in requests)
        {
            try
            {
                request.Review(links[item.LinkId], scope, actor.UserId, approve,
                    item.ExpectedRequestVersionNo, item.ExpectedLinkVersionNo, now);
            }
            catch (InvalidOperationException)
            {
                return false;
            }
        }

        if (!await reviewEffects.StageAsync(db, actor, scope, requests.Select(row => row.Request).ToArray(),
                approve, cancellationToken))
            return false;

        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return true;
    }
}
