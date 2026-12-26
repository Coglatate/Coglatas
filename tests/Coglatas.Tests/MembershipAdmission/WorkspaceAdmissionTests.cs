using Coglatas.Domain.Enums;
using Coglatas.Domain.MembershipAdmission;

namespace Coglatas.Tests.MembershipAdmission;

public sealed class WorkspaceAdmissionTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 14, 0, 0, 0, TimeSpan.Zero);

    [Fact]
    public void IssueBindsScopeAndOnlyProposesOrdinaryMembership()
    {
        var tenant = Guid.NewGuid();
        var workspace = Guid.NewGuid();
        var scope = new WorkspaceAdmissionScope(tenant, workspace);
        var id = Guid.NewGuid();
        var issuer = Guid.NewGuid();
        var link = WorkspaceAdmissionLink.Issue(id, scope, issuer, 500, Now, Now.AddDays(30));

        Assert.Equal(tenant, link.Scope.TenantId);
        Assert.Equal(workspace, link.Scope.WorkspaceId);
        Assert.Equal(id, link.Id);
        Assert.Equal(issuer, link.IssuerUserId);
        Assert.Equal(500, link.RequestLimit);
        Assert.Equal(0, link.SubmittedRequestCount);
        Assert.Equal(1L, link.VersionNo);
        Assert.Equal(Now, link.IssuedAtUtc);
        Assert.Equal(Now, link.ChangedAtUtc);
        Assert.Equal(Now.AddDays(30), link.ExpiresAtUtc);
        Assert.Equal(WorkspaceRole.Member, link.ProposedRole);
        Assert.Null(link.RevokedAtUtc);
        Assert.Null(link.RevokedByUserId);
        Assert.Equal(TimeSpan.FromDays(30), WorkspaceAdmissionLink.MaximumLifetime);
        Assert.Equal(500, WorkspaceAdmissionLink.MaximumRequestCount);
    }

    [Theory]
    [InlineData(0, 1)]
    [InlineData(501, 1)]
    [InlineData(1, 0)]
    [InlineData(1, -1)]
    [InlineData(1, 31)]
    public void RejectsUnboundedOrElapsedIssuance(int requestLimit, int days)
    {
        Assert.Throws<ArgumentException>(() => WorkspaceAdmissionLink.Issue(
            Guid.NewGuid(), Scope(), Guid.NewGuid(), requestLimit, Now, Now.AddDays(days)));
    }

    [Fact]
    public void RejectsEmptyResourceAndIssuerIdentities()
    {
        Assert.Throws<ArgumentException>(() => new WorkspaceAdmissionScope(Guid.Empty, Guid.NewGuid()));
        Assert.Throws<ArgumentException>(() => new WorkspaceAdmissionScope(Guid.NewGuid(), Guid.Empty));
        Assert.Throws<ArgumentException>(() => WorkspaceAdmissionLink.Issue(
            Guid.Empty, Scope(), Guid.NewGuid(), 1, Now, Now.AddDays(1)));
        Assert.Throws<ArgumentException>(() => WorkspaceAdmissionLink.Issue(
            Guid.NewGuid(), Scope(), Guid.Empty, 1, Now, Now.AddDays(1)));
    }

    [Fact]
    public void SubmissionConsumesOneSlotButOnlyCreatesPendingReview()
    {
        var link = Link(1);
        var requestId = Guid.NewGuid();
        var applicant = Guid.NewGuid();
        var request = link.Submit(link.Scope, requestId, applicant, 1, Now.AddMinutes(1));

        Assert.Equal(requestId, request.Id);
        Assert.Equal(link.Id, request.LinkId);
        Assert.Equal(link.Scope, request.Scope);
        Assert.Equal(applicant, request.ApplicantUserId);
        Assert.Equal(Now.AddMinutes(1), request.RequestedAtUtc);
        Assert.Equal(WorkspaceAdmissionRequestStatus.Pending, request.Status);
        Assert.Null(request.ReviewedAtUtc);
        Assert.Null(request.ReviewedByUserId);
        Assert.Equal(1L, request.VersionNo);
        Assert.Equal(1, link.SubmittedRequestCount);
        Assert.Equal(2L, link.VersionNo);
        Assert.Equal(Now.AddMinutes(1), link.ChangedAtUtc);

        Assert.Throws<InvalidOperationException>(() =>
            link.Submit(link.Scope, Guid.NewGuid(), Guid.NewGuid(), 2, Now.AddMinutes(2)));
        Assert.Equal(1, link.SubmittedRequestCount);
        Assert.Equal(2L, link.VersionNo);

        // A full link does not invalidate its last pending request.
        var reviewer = Guid.NewGuid();
        request.Review(link, link.Scope, reviewer, true, 1, 2, Now.AddMinutes(2));
        Assert.Equal(WorkspaceAdmissionRequestStatus.Approved, request.Status);
        Assert.Equal(reviewer, request.ReviewedByUserId);
        Assert.Equal(Now.AddMinutes(2), request.ReviewedAtUtc);
        Assert.Equal(2L, request.VersionNo);
        Assert.Equal(1, link.SubmittedRequestCount);
        Assert.Equal(2L, link.VersionNo);
    }

    [Fact]
    public void SubmissionDenialsDoNotConsumeCapacity()
    {
        var link = Link(2);
        var applicant = Guid.NewGuid();
        var requestId = Guid.NewGuid();
        var foreignTenant = new WorkspaceAdmissionScope(Guid.NewGuid(), link.Scope.WorkspaceId);
        var foreignWorkspace = new WorkspaceAdmissionScope(link.Scope.TenantId, Guid.NewGuid());
        foreach (var scope in new[] { foreignTenant, foreignWorkspace })
        {
            Assert.Throws<InvalidOperationException>(() =>
                link.Submit(scope, requestId, applicant, 1, Now));
        }

        Assert.Throws<InvalidOperationException>(() => link.Submit(link.Scope, requestId, applicant, 0, Now));
        Assert.Throws<InvalidOperationException>(() => link.Submit(link.Scope, Guid.Empty, applicant, 1, Now));
        Assert.Throws<InvalidOperationException>(() => link.Submit(link.Scope, requestId, Guid.Empty, 1, Now));
        Assert.Throws<InvalidOperationException>(() => link.Submit(link.Scope, requestId, applicant, 1, Now.AddTicks(-1)));
        Assert.Throws<InvalidOperationException>(() => link.Submit(link.Scope, requestId, applicant, 1, link.ExpiresAtUtc));
        Assert.Equal(0, link.SubmittedRequestCount);
        Assert.Equal(1L, link.VersionNo);
        Assert.Equal(Now, link.ChangedAtUtc);

        link.Submit(link.Scope, requestId, applicant, 1, Now);
        Assert.Throws<InvalidOperationException>(() =>
            link.Submit(link.Scope, Guid.NewGuid(), Guid.NewGuid(), 1, Now));
        Assert.Equal(1, link.SubmittedRequestCount);
    }

    [Fact]
    public void ReviewRejectsForeignLinkScopeSelfReviewStaleVersionAndDeadline()
    {
        var link = Link(2);
        var applicant = Guid.NewGuid();
        var reviewer = Guid.NewGuid();
        var request = link.Submit(link.Scope, Guid.NewGuid(), applicant, 1, Now.AddMinutes(1));
        var differentLink = WorkspaceAdmissionLink.Issue(Guid.NewGuid(), link.Scope, Guid.NewGuid(), 2, Now, Now.AddDays(1));
        var foreignScope = new WorkspaceAdmissionScope(Guid.NewGuid(), link.Scope.WorkspaceId);
        Assert.Throws<InvalidOperationException>(() => request.Review(differentLink, link.Scope, reviewer, true, 1, 1, Now.AddMinutes(2)));
        Assert.Throws<InvalidOperationException>(() => request.Review(link, foreignScope, reviewer, true, 1, 2, Now.AddMinutes(2)));
        Assert.Throws<InvalidOperationException>(() => request.Review(link, link.Scope, applicant, true, 1, 2, Now.AddMinutes(2)));
        Assert.Throws<InvalidOperationException>(() => request.Review(link, link.Scope, Guid.Empty, true, 1, 2, Now.AddMinutes(2)));
        Assert.Throws<InvalidOperationException>(() => request.Review(link, link.Scope, reviewer, true, 0, 2, Now.AddMinutes(2)));
        Assert.Throws<InvalidOperationException>(() => request.Review(link, link.Scope, reviewer, true, 1, 1, Now.AddMinutes(2)));
        Assert.Throws<InvalidOperationException>(() => request.Review(link, link.Scope, reviewer, true, 1, 2, Now));
        Assert.Throws<InvalidOperationException>(() => request.Review(link, link.Scope, reviewer, true, 1, 2, link.ExpiresAtUtc));

        Assert.Equal(WorkspaceAdmissionRequestStatus.Pending, request.Status);
        Assert.Equal(1L, request.VersionNo);
        Assert.Null(request.ReviewedByUserId);
        Assert.Null(request.ReviewedAtUtc);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void ReviewIsTerminalAndDoesNotReleaseSubmissionSlots(bool approve)
    {
        var link = Link(2);
        var request = link.Submit(link.Scope, Guid.NewGuid(), Guid.NewGuid(), 1, Now);
        var reviewer = Guid.NewGuid();
        request.Review(link, link.Scope, reviewer, approve, 1, 2, Now);
        Assert.Equal(approve ? WorkspaceAdmissionRequestStatus.Approved : WorkspaceAdmissionRequestStatus.Rejected, request.Status);
        Assert.Equal(2L, request.VersionNo);
        Assert.Equal(1, link.SubmittedRequestCount);
        Assert.Throws<InvalidOperationException>(() => request.Review(link, link.Scope, reviewer, !approve, 2, 2, Now));
        Assert.Equal(2L, request.VersionNo);
    }

    [Fact]
    public void RevocationIsTerminalAndBlocksBothNewSubmissionsAndPendingReviews()
    {
        var link = Link(2);
        var request = link.Submit(link.Scope, Guid.NewGuid(), Guid.NewGuid(), 1, Now);
        var actor = Guid.NewGuid();
        Assert.Throws<InvalidOperationException>(() => link.Revoke(
            new WorkspaceAdmissionRevocation(Scope(), actor, 2, Now)));
        Assert.Throws<InvalidOperationException>(() => link.Revoke(
            new WorkspaceAdmissionRevocation(link.Scope, actor, 1, Now)));
        Assert.Throws<InvalidOperationException>(() => link.Revoke(
            new WorkspaceAdmissionRevocation(link.Scope, Guid.Empty, 2, Now)));
        Assert.Throws<InvalidOperationException>(() => link.Revoke(
            new WorkspaceAdmissionRevocation(link.Scope, actor, 2, Now.AddTicks(-1))));
        Assert.Null(link.RevokedAtUtc);
        Assert.Null(link.RevokedByUserId);
        Assert.Equal(2, link.VersionNo);
        link.Revoke(new WorkspaceAdmissionRevocation(link.Scope, actor, 2, Now.AddMinutes(1)));
        Assert.Equal(actor, link.RevokedByUserId);
        Assert.Equal(Now.AddMinutes(1), link.RevokedAtUtc);
        Assert.Equal(3L, link.VersionNo);
        Assert.Throws<InvalidOperationException>(() => link.Revoke(
            new WorkspaceAdmissionRevocation(link.Scope, actor, 3, Now.AddMinutes(2))));
        Assert.Throws<InvalidOperationException>(() => link.Submit(link.Scope, Guid.NewGuid(), Guid.NewGuid(), 3, Now.AddMinutes(2)));
        Assert.Throws<InvalidOperationException>(() => request.Review(link, link.Scope, actor, true, 1, 3, Now.AddMinutes(2)));
        Assert.Equal(1, link.SubmittedRequestCount);
        Assert.Equal(3L, link.VersionNo);
        Assert.Equal(WorkspaceAdmissionRequestStatus.Pending, request.Status);
    }

    [Fact]
    public void StoresUtcEvenWhenTheHostSuppliesAnEquivalentOffset()
    {
        var scope = Scope();
        var offsetTime = Now.ToOffset(TimeSpan.FromHours(9));
        var link = WorkspaceAdmissionLink.Issue(Guid.NewGuid(), scope, Guid.NewGuid(), 2, offsetTime, offsetTime.AddDays(1));
        var request = link.Submit(scope, Guid.NewGuid(), Guid.NewGuid(), 1, offsetTime);
        request.Review(link, scope, Guid.NewGuid(), true, 1, 2, offsetTime);
        Assert.Equal(TimeSpan.Zero, link.IssuedAtUtc.Offset);
        Assert.Equal(TimeSpan.Zero, link.ExpiresAtUtc.Offset);
        Assert.Equal(TimeSpan.Zero, link.ChangedAtUtc.Offset);
        Assert.Equal(TimeSpan.Zero, request.RequestedAtUtc.Offset);
        Assert.Equal(TimeSpan.Zero, request.ReviewedAtUtc!.Value.Offset);
    }

    private static WorkspaceAdmissionScope Scope() => new(Guid.NewGuid(), Guid.NewGuid());

    private static WorkspaceAdmissionLink Link(int limit) =>
        WorkspaceAdmissionLink.Issue(Guid.NewGuid(), Scope(), Guid.NewGuid(), limit, Now, Now.AddDays(1));
}
