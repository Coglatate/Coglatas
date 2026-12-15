using Coglatas.Domain.Enums;

namespace Coglatas.Domain.MembershipAdmission;

/// <summary>Resource identity only; equality does not establish access authority.</summary>
public sealed record WorkspaceAdmissionScope
{
    public WorkspaceAdmissionScope(Guid tenantId, Guid workspaceId)
    {
        if (tenantId == Guid.Empty || workspaceId == Guid.Empty)
            throw new ArgumentException("Both Tenant and Workspace identities are required.");

        TenantId = tenantId;
        WorkspaceId = workspaceId;
    }

    public Guid TenantId { get; }
    public Guid WorkspaceId { get; }
}

public enum WorkspaceAdmissionRequestStatus
{
    Pending,
    Approved,
    Rejected
}

/// <summary>
/// Candidate manual-admission lifecycle. This aggregate does not authenticate
/// applicants, validate link credentials, create memberships or authorize reviewers.
/// A future Application/store owner must enforce current authority, request
/// uniqueness and atomic conditional persistence before using these transitions.
/// </summary>
public sealed class WorkspaceAdmissionLink
{
    public const int MaximumRequestCount = 500;
    public static TimeSpan MaximumLifetime => TimeSpan.FromDays(30);

    // Scalar parameters bind to mapped properties during EF materialization.
    private WorkspaceAdmissionLink(Guid id, Guid tenantId, Guid workspaceId, Guid issuerUserId,
        int requestLimit, DateTimeOffset issuedAtUtc, DateTimeOffset expiresAtUtc)
    {
        Id = id;
        TenantId = tenantId;
        WorkspaceId = workspaceId;
        IssuerUserId = issuerUserId;
        RequestLimit = requestLimit;
        IssuedAtUtc = issuedAtUtc.ToUniversalTime();
        ExpiresAtUtc = expiresAtUtc.ToUniversalTime();
        ChangedAtUtc = IssuedAtUtc;
    }

    public Guid Id { get; private init; }
    public Guid TenantId { get; private init; }
    public Guid WorkspaceId { get; private init; }
    public WorkspaceAdmissionScope Scope => new(TenantId, WorkspaceId);
    public Guid IssuerUserId { get; private init; }
    public int RequestLimit { get; private init; }
    public int SubmittedRequestCount { get; private set; }
    public long VersionNo { get; private set; } = 1;
    public DateTimeOffset IssuedAtUtc { get; private init; }
    public DateTimeOffset ExpiresAtUtc { get; private init; }
    public DateTimeOffset ChangedAtUtc { get; private set; }
    public DateTimeOffset? RevokedAtUtc { get; private set; }
    public Guid? RevokedByUserId { get; private set; }

    /// <summary>Initial proposal has no configurable or elevated role.</summary>
    public WorkspaceRole ProposedRole => WorkspaceRole.Member;

    public static WorkspaceAdmissionLink Issue(Guid id, WorkspaceAdmissionScope scope, Guid issuerUserId,
        int requestLimit, DateTimeOffset utcNow, DateTimeOffset expiresAtUtc)
    {
        ArgumentNullException.ThrowIfNull(scope);
        var lifetime = expiresAtUtc - utcNow;
        if (id == Guid.Empty || issuerUserId == Guid.Empty ||
            requestLimit is < 1 or > MaximumRequestCount ||
            lifetime <= TimeSpan.Zero || lifetime > MaximumLifetime)
        {
            throw new ArgumentException("Admission link identity, limit or lifetime is invalid.");
        }

        return new WorkspaceAdmissionLink(id, scope.TenantId, scope.WorkspaceId, issuerUserId,
            requestLimit, utcNow, expiresAtUtc);
    }

    /// <summary>
    /// Reserve one submission and create a pending request. The store must persist
    /// both changes atomically, with a version compare-and-swap and uniqueness
    /// on the scoped link/applicant identity. Failed or duplicate writes reserve nothing.
    /// </summary>
    public WorkspaceAdmissionRequest Submit(WorkspaceAdmissionScope currentScope, Guid requestId,
        Guid applicantUserId, long expectedVersionNo, DateTimeOffset utcNow)
    {
        RequireCurrent(currentScope, expectedVersionNo, utcNow);
        if (requestId == Guid.Empty || applicantUserId == Guid.Empty || SubmittedRequestCount >= RequestLimit)
            throw new InvalidOperationException("Admission request cannot be submitted.");

        var request = new WorkspaceAdmissionRequest(requestId, TenantId, WorkspaceId, Id, applicantUserId, utcNow);
        SubmittedRequestCount++;
        Advance(utcNow);
        return request;
    }

    /// <summary>Revocation is terminal and does not modify existing memberships.</summary>
    public void Revoke(WorkspaceAdmissionScope currentScope, Guid actorUserId,
        long expectedVersionNo, DateTimeOffset utcNow)
    {
        if (Scope != currentScope || VersionNo != expectedVersionNo || RevokedAtUtc.HasValue ||
            utcNow < ChangedAtUtc || actorUserId == Guid.Empty)
        {
            throw new InvalidOperationException("Admission link cannot be revoked.");
        }

        RevokedByUserId = actorUserId;
        RevokedAtUtc = utcNow.ToUniversalTime();
        Advance(utcNow);
    }

    // Capacity is checked at submission, not at review: the last reserved
    // request may still be reviewed while the link is valid.
    internal void RequireCurrent(WorkspaceAdmissionScope currentScope,
        long expectedVersionNo, DateTimeOffset utcNow)
    {
        if (Scope != currentScope || VersionNo != expectedVersionNo || RevokedAtUtc.HasValue ||
            utcNow < ChangedAtUtc || utcNow >= ExpiresAtUtc)
        {
            throw new InvalidOperationException("Admission link is not current.");
        }
    }

    private void Advance(DateTimeOffset utcNow)
    {
        VersionNo++;
        ChangedAtUtc = utcNow.ToUniversalTime();
    }
}

/// <summary>A review record, never a membership or an authorization grant.</summary>
public sealed class WorkspaceAdmissionRequest
{
    // Both domain creation and EF materialization use the same scalar constructor.
    internal WorkspaceAdmissionRequest(Guid id, Guid tenantId, Guid workspaceId, Guid linkId,
        Guid applicantUserId, DateTimeOffset requestedAtUtc)
    {
        Id = id;
        TenantId = tenantId;
        WorkspaceId = workspaceId;
        LinkId = linkId;
        ApplicantUserId = applicantUserId;
        RequestedAtUtc = requestedAtUtc.ToUniversalTime();
    }

    public Guid Id { get; private init; }
    public Guid TenantId { get; private init; }
    public Guid WorkspaceId { get; private init; }
    public WorkspaceAdmissionScope Scope => new(TenantId, WorkspaceId);
    public Guid LinkId { get; private init; }
    public Guid ApplicantUserId { get; private init; }
    public DateTimeOffset RequestedAtUtc { get; private init; }
    public WorkspaceAdmissionRequestStatus Status { get; private set; } = WorkspaceAdmissionRequestStatus.Pending;
    public long VersionNo { get; private set; } = 1;
    public Guid? ReviewedByUserId { get; private set; }
    public DateTimeOffset? ReviewedAtUtc { get; private set; }

    /// <summary>
    /// Record one explicit review under the current link. The caller must prove
    /// the reviewer's current scoped permission and the applicant's eligibility.
    /// Approval alone never creates or changes a membership.
    /// </summary>
    public void Review(WorkspaceAdmissionLink currentLink, WorkspaceAdmissionScope currentScope,
        Guid reviewerUserId, bool approve, long expectedRequestVersionNo,
        long expectedLinkVersionNo, DateTimeOffset utcNow)
    {
        ArgumentNullException.ThrowIfNull(currentLink);
        if (Status != WorkspaceAdmissionRequestStatus.Pending || VersionNo != expectedRequestVersionNo ||
            Scope != currentScope || LinkId != currentLink.Id || Scope != currentLink.Scope ||
            reviewerUserId == Guid.Empty || reviewerUserId == ApplicantUserId || utcNow < RequestedAtUtc)
        {
            throw new InvalidOperationException("Admission request cannot be reviewed.");
        }

        currentLink.RequireCurrent(currentScope, expectedLinkVersionNo, utcNow);
        Status = approve ? WorkspaceAdmissionRequestStatus.Approved : WorkspaceAdmissionRequestStatus.Rejected;
        ReviewedByUserId = reviewerUserId;
        ReviewedAtUtc = utcNow.ToUniversalTime();
        VersionNo++;
    }
}
