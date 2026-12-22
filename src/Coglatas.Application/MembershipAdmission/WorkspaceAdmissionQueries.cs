using System.Text.Json.Serialization;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Domain.MembershipAdmission;

namespace Coglatas.Application.MembershipAdmission;

public sealed record WorkspaceAdmissionLinkCursor(DateTimeOffset IssuedAtUtc, Guid LinkId);
public sealed record WorkspaceAdmissionRequestCursor(DateTimeOffset RequestedAtUtc, Guid LinkId, Guid RequestId);
public sealed record WorkspaceAdmissionPage<TItem, TCursor>(
    Guid WorkspaceId, IReadOnlyList<TItem> Items, TCursor? NextCursor) where TCursor : class;

public sealed record WorkspaceAdmissionLinkListItem(Guid LinkId, DateTimeOffset IssuedAtUtc,
    DateTimeOffset ExpiresAtUtc, DateTimeOffset? RevokedAtUtc, int RequestLimit,
    int SubmittedRequestCount, long VersionNo);

public sealed record WorkspaceAdmissionRequestListItem(Guid LinkId, Guid RequestId, string? ApplicantName,
    DateTimeOffset RequestedAtUtc, DateTimeOffset ReviewUntilUtc,
    [property: JsonConverter(typeof(JsonStringEnumConverter<WorkspaceAdmissionRequestStatus>))]
    WorkspaceAdmissionRequestStatus Status,
    long RequestVersion, long LinkVersion, bool ReviewAllowed);

/// <summary>Only the current applicant's projection; not an authorization grant.</summary>
public sealed record WorkspaceAdmissionApplicantView(Guid WorkspaceId, string WorkspaceName,
    string Status, Guid? RequestId);

public static class WorkspaceAdmissionReadLimits
{
    private const int MaximumPageSize = 50;

    public static bool ValidLinkPage(int take, WorkspaceAdmissionLinkCursor? after) =>
        take is >= 1 and <= MaximumPageSize &&
        (after is null || (after.LinkId != Guid.Empty && after.IssuedAtUtc.Offset == TimeSpan.Zero));

    public static bool ValidRequestPage(int take, WorkspaceAdmissionRequestCursor? after) =>
        take is >= 1 and <= MaximumPageSize &&
        (after is null || (after.LinkId != Guid.Empty && after.RequestId != Guid.Empty &&
                           after.RequestedAtUtc.Offset == TimeSpan.Zero));
}

public interface IWorkspaceAdmissionReadStore
{
    Task<WorkspaceAdmissionPage<WorkspaceAdmissionLinkListItem, WorkspaceAdmissionLinkCursor>?> ListLinksAsync(
        WorkspaceAdmissionActor actor, Guid workspaceId, int take, WorkspaceAdmissionLinkCursor? after,
        CancellationToken cancellationToken);

    Task<WorkspaceAdmissionPage<WorkspaceAdmissionRequestListItem, WorkspaceAdmissionRequestCursor>?> ListRequestsAsync(
        WorkspaceAdmissionActor actor, Guid workspaceId, int take, WorkspaceAdmissionRequestCursor? after,
        CancellationToken cancellationToken);

    Task<WorkspaceAdmissionApplicantView?> ReadOwnAsync(WorkspaceAdmissionActor actor, string credentialHash,
        CancellationToken cancellationToken);
}

/// <summary>
/// Unregistered candidate. Only the server-captured actor reaches the store.
/// Null uniformly represents unavailable or denied reads; do not reveal which
/// prerequisite failed. A cursor is a position, not authority.
/// </summary>
public sealed class WorkspaceAdmissionQueries(ICurrentUser currentUser, ICurrentTenant currentTenant,
    WorkspaceAdmissionCredentials credentials, IWorkspaceAdmissionReadStore store)
{
    public async Task<WorkspaceAdmissionPage<WorkspaceAdmissionLinkListItem, WorkspaceAdmissionLinkCursor>?> ListLinksAsync(
        Guid workspaceId, int take, WorkspaceAdmissionLinkCursor? after = null,
        CancellationToken cancellationToken = default)
    {
        var actor = WorkspaceAdmissionActor.Capture(currentUser, currentTenant);
        if (actor is null || workspaceId == Guid.Empty || !WorkspaceAdmissionReadLimits.ValidLinkPage(take, after))
            return null;

        var page = await store.ListLinksAsync(actor, workspaceId, take, after, cancellationToken);
        return WorkspaceAdmissionActor.Capture(currentUser, currentTenant) == actor &&
               page?.WorkspaceId == workspaceId ? page : null;
    }

    public async Task<WorkspaceAdmissionPage<WorkspaceAdmissionRequestListItem, WorkspaceAdmissionRequestCursor>?> ListRequestsAsync(
        Guid workspaceId, int take, WorkspaceAdmissionRequestCursor? after = null,
        CancellationToken cancellationToken = default)
    {
        var actor = WorkspaceAdmissionActor.Capture(currentUser, currentTenant);
        if (actor is null || workspaceId == Guid.Empty || !WorkspaceAdmissionReadLimits.ValidRequestPage(take, after))
            return null;

        var page = await store.ListRequestsAsync(actor, workspaceId, take, after, cancellationToken);
        return WorkspaceAdmissionActor.Capture(currentUser, currentTenant) == actor &&
               page?.WorkspaceId == workspaceId ? page : null;
    }

    public async Task<WorkspaceAdmissionApplicantView?> ReadOwnAsync(string? token,
        CancellationToken cancellationToken = default)
    {
        var actor = WorkspaceAdmissionActor.Capture(currentUser, currentTenant);
        if (actor is null)
            return null;

        var hash = credentials.HashForLookup(token);
        if (!WorkspaceAdmissionCredentials.IsCanonicalHash(hash))
            return null;

        var view = await store.ReadOwnAsync(actor, hash!, cancellationToken);
        return WorkspaceAdmissionActor.Capture(currentUser, currentTenant) == actor ? view : null;
    }
}
