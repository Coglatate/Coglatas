using System.Text.Json.Serialization;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Domain.MembershipAdmission;

namespace Coglatas.Application.MembershipAdmission;

/// <summary>
/// Store owns the transaction and current authority check. A non-null result
/// certifies a committed record only. No raw credential crosses this boundary.
/// </summary>
public interface IWorkspaceAdmissionCommandStore
{
    Task<WorkspaceAdmissionLink?> TryIssueAsync(WorkspaceAdmissionActor actor, Guid workspaceId,
        int requestLimit, int validForDays, string credentialHash, CancellationToken cancellationToken);

    Task<WorkspaceAdmissionRequest?> TrySubmitAsync(WorkspaceAdmissionActor actor,
        string credentialHash, CancellationToken cancellationToken);

    Task<bool> TryRevokeAsync(WorkspaceAdmissionActor actor, Guid workspaceId, Guid linkId,
        long expectedLinkVersionNo, CancellationToken cancellationToken);

    Task<bool> TryReviewBatchAsync(WorkspaceAdmissionActor actor, Guid workspaceId, bool approve,
        IReadOnlyList<WorkspaceAdmissionReviewItem> items, CancellationToken cancellationToken);
}

/// <summary>Creation-only result. Explicit authorized transport must project the secret.</summary>
public sealed class WorkspaceAdmissionIssuedLink
{
    internal WorkspaceAdmissionIssuedLink(WorkspaceAdmissionLink link, string token)
    {
        LinkId = link.Id;
        WorkspaceId = link.WorkspaceId;
        RequestLimit = link.RequestLimit;
        ExpiresAtUtc = link.ExpiresAtUtc;
        VersionNo = link.VersionNo;
        Token = token;
    }

    public Guid LinkId { get; }
    public Guid WorkspaceId { get; }
    public int RequestLimit { get; }
    public DateTimeOffset ExpiresAtUtc { get; }
    public long VersionNo { get; }

    [JsonIgnore]
    public string Token { get; }

    public override string ToString() => nameof(WorkspaceAdmissionIssuedLink);
}

/// <summary>Identity and versions selected by the reviewer; no role or actor authority.</summary>
public sealed record WorkspaceAdmissionReviewItem(Guid LinkId, Guid RequestId,
    long ExpectedRequestVersionNo, long ExpectedLinkVersionNo);

public static class WorkspaceAdmissionReviewBatch
{
    public const int MaximumItems = 50;

    public static bool IsValid(IReadOnlyList<WorkspaceAdmissionReviewItem?>? items)
    {
        if (items is null || items.Count is < 1 or > MaximumItems)
            return false;

        var requests = new HashSet<Guid>();
        var linkVersions = new Dictionary<Guid, long>();
        foreach (var item in items)
        {
            if (item is null || item.LinkId == Guid.Empty || item.RequestId == Guid.Empty ||
                item.ExpectedRequestVersionNo < 1 || item.ExpectedLinkVersionNo < 1 ||
                !requests.Add(item.RequestId))
                return false;

            if (linkVersions.TryGetValue(item.LinkId, out var version) &&
                version != item.ExpectedLinkVersionNo)
                return false;

            linkVersions[item.LinkId] = item.ExpectedLinkVersionNo;
        }

        return true;
    }
}

public sealed record WorkspaceAdmissionSubmissionReceipt(Guid WorkspaceId, Guid RequestId,
    WorkspaceAdmissionRequestStatus Status);

/// <summary>
/// Unregistered integrated command candidate. Scope/actor are obtained from
/// the server context. A failed or changed-context response never exposes the
/// credential. A null after a successful commit is not proof of rollback.
/// </summary>
public sealed class WorkspaceAdmissionCommands(ICurrentUser currentUser, ICurrentTenant currentTenant,
    WorkspaceAdmissionCredentials credentials, IWorkspaceAdmissionCommandStore store)
{
    public async Task<WorkspaceAdmissionIssuedLink?> IssueAsync(Guid workspaceId, int requestLimit,
        int validForDays, CancellationToken cancellationToken = default)
    {
        var actor = WorkspaceAdmissionActor.Capture(currentUser, currentTenant);
        if (actor is null || workspaceId == Guid.Empty ||
            requestLimit is < 1 or > WorkspaceAdmissionLink.MaximumRequestCount ||
            validForDays < 1 || validForDays > WorkspaceAdmissionLink.MaximumLifetime.TotalDays)
            return null;

        var credential = credentials.Issue();
        var link = await store.TryIssueAsync(actor, workspaceId, requestLimit, validForDays,
            credential.Hash, cancellationToken);
        if (link is null || WorkspaceAdmissionActor.Capture(currentUser, currentTenant) != actor ||
            link.TenantId != actor.TenantId || link.WorkspaceId != workspaceId ||
            link.IssuerUserId != actor.UserId || link.RequestLimit != requestLimit ||
            link.VersionNo != 1 || link.SubmittedRequestCount != 0 || link.RevokedAtUtc.HasValue)
            return null;

        return new WorkspaceAdmissionIssuedLink(link, credential.Token);
    }

    // The applicant provides only the opaque credential. The store resolves
    // the Workspace from the scoped persisted hash, not from request input.
    public async Task<WorkspaceAdmissionSubmissionReceipt?> SubmitAsync(string? token,
        CancellationToken cancellationToken = default)
    {
        var actor = WorkspaceAdmissionActor.Capture(currentUser, currentTenant);
        if (actor is null)
            return null;

        var hash = credentials.HashForLookup(token);
        if (!WorkspaceAdmissionCredentials.IsCanonicalHash(hash))
            return null;

        var request = await store.TrySubmitAsync(actor, hash!, cancellationToken);
        if (request is null || WorkspaceAdmissionActor.Capture(currentUser, currentTenant) != actor ||
            request.TenantId != actor.TenantId || request.ApplicantUserId != actor.UserId ||
            request.Status != WorkspaceAdmissionRequestStatus.Pending || request.VersionNo != 1)
            return null;

        return new WorkspaceAdmissionSubmissionReceipt(request.WorkspaceId, request.Id, request.Status);
    }

    public async Task<bool> RevokeAsync(Guid workspaceId, Guid linkId, long expectedLinkVersionNo,
        CancellationToken cancellationToken = default)
    {
        var actor = WorkspaceAdmissionActor.Capture(currentUser, currentTenant);
        if (actor is null || workspaceId == Guid.Empty || linkId == Guid.Empty || expectedLinkVersionNo < 1)
            return false;

        var revoked = await store.TryRevokeAsync(actor, workspaceId, linkId, expectedLinkVersionNo, cancellationToken);
        return revoked && WorkspaceAdmissionActor.Capture(currentUser, currentTenant) == actor;
    }

    /// <summary>
    /// Atomic manual review of a bounded selection with required store effects.
    /// Success describes a committed operation, not a session or access token.
    /// The production effects adapter must stage canonical membership on approval.
    /// </summary>
    public async Task<bool> ReviewBatchAsync(Guid workspaceId, bool approve,
        IReadOnlyList<WorkspaceAdmissionReviewItem?>? items, CancellationToken cancellationToken = default)
    {
        var actor = WorkspaceAdmissionActor.Capture(currentUser, currentTenant);
        if (actor is null || workspaceId == Guid.Empty || items is null ||
            items.Count is < 1 or > WorkspaceAdmissionReviewBatch.MaximumItems)
            return false;

        var capturedItems = items.ToArray();
        if (!WorkspaceAdmissionReviewBatch.IsValid(capturedItems))
            return false;

        var reviewed = await store.TryReviewBatchAsync(actor, workspaceId, approve,
            capturedItems.OfType<WorkspaceAdmissionReviewItem>().ToArray(), cancellationToken);
        return reviewed && WorkspaceAdmissionActor.Capture(currentUser, currentTenant) == actor;
    }
}
