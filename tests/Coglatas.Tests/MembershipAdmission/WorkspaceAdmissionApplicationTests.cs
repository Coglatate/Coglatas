using System.Text.Json;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.MembershipAdmission;
using Coglatas.Domain.Enums;
using Coglatas.Domain.MembershipAdmission;
using Coglatas.Domain.Entities;
using Coglatas.Infrastructure.Security;

namespace Coglatas.Tests.MembershipAdmission;

public sealed class WorkspaceAdmissionAuthorizationTests
{
    [Theory]
    [InlineData(WorkspaceRole.Owner)]
    [InlineData(WorkspaceRole.Admin)]
    public async Task CurrentActiveScopedManagerCanPrepareManagementOperations(WorkspaceRole role)
    {
        var fixture = new Fixture();
        fixture.Reader.Snapshot = fixture.Facts with { WorkspaceMembershipStatus = MembershipStatus.Active, WorkspaceRole = role };
        using var cancellation = new CancellationTokenSource();
        var expectedLookup = (fixture.Tenant.TenantId, fixture.WorkspaceId, fixture.Actor.UserId!.Value,
            fixture.Actor.SessionId!.Value, cancellation.Token);
        foreach (var operation in new[] { WorkspaceAdmissionOperation.Issue, WorkspaceAdmissionOperation.Review, WorkspaceAdmissionOperation.Revoke })
        {
            Assert.True(await fixture.Policy.CanPrepareAsync(fixture.WorkspaceId, operation, cancellation.Token));
            Assert.Equal(expectedLookup, fixture.Reader.LastRead);
        }
        Assert.Equal(3, fixture.Reader.Calls);
        Assert.False(await fixture.Policy.CanPrepareAsync(fixture.WorkspaceId, WorkspaceAdmissionOperation.Submit,
            cancellation.Token));
    }

    [Theory]
    [InlineData(WorkspaceRole.Member)]
    [InlineData(WorkspaceRole.Adviser)]
    [InlineData(WorkspaceRole.ReadOnly)]
    public async Task OrdinaryWorkspaceRolesAndSystemClaimsDoNotGrantAdmissionManagement(WorkspaceRole role)
    {
        var fixture = new Fixture { Actor = { SystemRole = SystemRole.SystemAdmin } };
        fixture.Reader.Snapshot = fixture.Facts with { WorkspaceMembershipStatus = MembershipStatus.Active, WorkspaceRole = role };
        Assert.False(await fixture.Policy.CanPrepareAsync(fixture.WorkspaceId, WorkspaceAdmissionOperation.Issue));
        Assert.False(await fixture.Policy.CanPrepareAsync(fixture.WorkspaceId, WorkspaceAdmissionOperation.Review));
        Assert.False(await fixture.Policy.CanPrepareAsync(fixture.WorkspaceId, WorkspaceAdmissionOperation.Revoke));
    }

    [Fact]
    public async Task VerifiedCurrentTenantApplicantWithoutWorkspaceMembershipMayPrepareSubmission()
    {
        var fixture = new Fixture();
        Assert.True(await fixture.Policy.CanPrepareAsync(fixture.WorkspaceId, WorkspaceAdmissionOperation.Submit));

        fixture.Reader.Snapshot = fixture.Facts with { VerifiedIdentity = false };
        Assert.False(await fixture.Policy.CanPrepareAsync(fixture.WorkspaceId, WorkspaceAdmissionOperation.Submit));
        fixture.Reader.Snapshot = fixture.Facts with { ActiveTenantIdentity = false };
        Assert.False(await fixture.Policy.CanPrepareAsync(fixture.WorkspaceId, WorkspaceAdmissionOperation.Submit));
        fixture.Reader.Snapshot = fixture.Facts with { WorkspaceMembershipStatus = MembershipStatus.Pending, WorkspaceRole = WorkspaceRole.Member };
        Assert.False(await fixture.Policy.CanPrepareAsync(fixture.WorkspaceId, WorkspaceAdmissionOperation.Submit));
    }

    [Fact]
    public async Task MissingOrInconsistentCurrentFactsFailClosed()
    {
        var fixture = new Fixture();
        foreach (var facts in new[]
        {
            null,
            fixture.Facts with { ActiveSession = false },
            fixture.Facts with { ActiveAccount = false },
            fixture.Facts with { ActiveTenant = false },
            fixture.Facts with { ActiveWorkspace = false },
            fixture.Facts with { ActiveTenantIdentity = false },
            fixture.Facts with { TenantId = Guid.NewGuid() },
            fixture.Facts with { WorkspaceId = Guid.NewGuid() },
            fixture.Facts with { UserId = Guid.NewGuid() },
            fixture.Facts with { SessionId = Guid.NewGuid() },
            fixture.Facts with { WorkspaceRole = WorkspaceRole.Owner }
        })
        {
            fixture.Reader.Snapshot = facts;
            Assert.False(await fixture.Policy.CanPrepareAsync(fixture.WorkspaceId, WorkspaceAdmissionOperation.Submit));
        }
    }

    [Fact]
    public async Task RejectsAnonymousMissingSessionPlatformAndUnknownOperationBeforeRead()
    {
        var fixture = new Fixture { Actor = { IsAuthenticated = false } };
        Assert.False(await fixture.Policy.CanPrepareAsync(fixture.WorkspaceId, WorkspaceAdmissionOperation.Submit));
        fixture.Actor.IsAuthenticated = true;
        fixture.Actor.SessionId = null;
        Assert.False(await fixture.Policy.CanPrepareAsync(fixture.WorkspaceId, WorkspaceAdmissionOperation.Submit));
        fixture.Actor.SessionId = fixture.Facts.SessionId;
        fixture.Tenant.IsPlatformScope = true;
        Assert.False(await fixture.Policy.CanPrepareAsync(fixture.WorkspaceId, WorkspaceAdmissionOperation.Submit));
        fixture.Tenant.IsPlatformScope = false;
        Assert.False(await fixture.Policy.CanPrepareAsync(Guid.Empty, WorkspaceAdmissionOperation.Submit));
        Assert.False(await fixture.Policy.CanPrepareAsync(fixture.WorkspaceId, (WorkspaceAdmissionOperation)100));
        Assert.Equal(0, fixture.Reader.Calls);
    }

    [Fact]
    public async Task ReplacedSessionOrTenantDuringReadCannotReuseOldAuthority()
    {
        var fixture = new Fixture();
        fixture.Reader.BeforeReturn = () => fixture.Actor.SessionId = Guid.NewGuid();
        Assert.False(await fixture.Policy.CanPrepareAsync(fixture.WorkspaceId, WorkspaceAdmissionOperation.Submit));
        fixture.Actor.SessionId = fixture.Facts.SessionId;
        fixture.Reader.BeforeReturn = () => fixture.Tenant.TenantId = Guid.NewGuid();
        Assert.False(await fixture.Policy.CanPrepareAsync(fixture.WorkspaceId, WorkspaceAdmissionOperation.Submit));
    }

    [Fact]
    public void OwnApprovedReceiptRequiresCurrentActorSessionAndExactRequestIdentity()
    {
        var fixture = new Fixture();
        var facts = fixture.Facts;
        var actor = new WorkspaceAdmissionActor(facts.TenantId, facts.UserId, facts.SessionId);
        var scope = new WorkspaceAdmissionScope(facts.TenantId, facts.WorkspaceId);
        var now = new DateTimeOffset(2026, 12, 14, 0, 0, 0, TimeSpan.Zero);
        var reviewer = Guid.NewGuid();
        var link = WorkspaceAdmissionLink.Issue(Guid.NewGuid(), scope, reviewer, 1, now, now.AddDays(1));
        var request = link.Submit(scope, Guid.NewGuid(), actor.UserId, 1, now);
        Assert.True(WorkspaceAdmissionAuthorityPolicy.AllowsOwnReceipt(actor, scope.WorkspaceId, link.Id, facts, request));
        Assert.False(WorkspaceAdmissionAuthorityPolicy.AllowsOwnReceipt(actor, scope.WorkspaceId, link.Id,
            facts with { VerifiedIdentity = false }, request));

        var memberFacts = facts with { VerifiedIdentity = false, WorkspaceMembershipStatus = MembershipStatus.Active,
            WorkspaceRole = WorkspaceRole.Member };
        Assert.False(WorkspaceAdmissionAuthorityPolicy.AllowsOwnReceipt(actor, scope.WorkspaceId, link.Id, memberFacts, request));
        request.Review(link, scope, reviewer, true, 1, 2, now);
        Assert.True(WorkspaceAdmissionAuthorityPolicy.AllowsOwnReceipt(actor, scope.WorkspaceId, link.Id, memberFacts, request));
        Assert.False(WorkspaceAdmissionAuthorityPolicy.AllowsOwnReceipt(actor, scope.WorkspaceId, link.Id,
            memberFacts with { ActiveSession = false }, request));
        Assert.False(WorkspaceAdmissionAuthorityPolicy.AllowsOwnReceipt(actor, scope.WorkspaceId, link.Id, memberFacts, null));
        Assert.False(WorkspaceAdmissionAuthorityPolicy.AllowsOwnReceipt(actor, scope.WorkspaceId, Guid.NewGuid(), memberFacts, request));
        var other = actor with { UserId = Guid.NewGuid() };
        Assert.False(WorkspaceAdmissionAuthorityPolicy.AllowsOwnReceipt(other, scope.WorkspaceId, link.Id,
            memberFacts with { UserId = other.UserId }, request));
    }

    [Fact]
    public void AdmissionMembershipPolicyRequiresCanonicalGeneralAndNoExistingRelationship()
    {
        var tenant = Guid.NewGuid();
        var workspace = Guid.NewGuid();
        var general = new Conversation
        {
            TenantId = tenant, WorkspaceId = workspace, Type = ConversationType.WorkspaceChannel,
            DefaultKind = ConversationDefaultKind.WorkspaceGeneral, Visibility = ConversationVisibility.PublicWithinScope
        };
        Assert.True(WorkspaceAdmissionMembershipPolicy.AllowsCanonicalGeneral(tenant, workspace, general));
        Assert.False(WorkspaceAdmissionMembershipPolicy.AllowsCanonicalGeneral(tenant, workspace, null));
        Assert.False(WorkspaceAdmissionMembershipPolicy.AllowsCanonicalGeneral(Guid.NewGuid(), workspace, general));
        general.IsArchived = true;
        Assert.False(WorkspaceAdmissionMembershipPolicy.AllowsCanonicalGeneral(tenant, workspace, general));
        Assert.True(WorkspaceAdmissionMembershipPolicy.AllowsNewRelationship(false, false));
        Assert.False(WorkspaceAdmissionMembershipPolicy.AllowsNewRelationship(true, false));
        Assert.False(WorkspaceAdmissionMembershipPolicy.AllowsNewRelationship(false, true));
    }

    private sealed class Fixture
    {
        public Guid WorkspaceId { get; } = Guid.NewGuid();
        public ActorContext Actor { get; } = new();
        public TenantContext Tenant { get; } = new();
        public AuthorityReader Reader { get; } = new();
        public WorkspaceAdmissionAuthoritySnapshot Facts { get; }
        public WorkspaceAdmissionAuthorization Policy { get; }

        public Fixture()
        {
            Facts = new(Tenant.TenantId, WorkspaceId, Actor.UserId!.Value, Actor.SessionId!.Value,
                true, true, true, true, true, true, null, null);
            Reader.Snapshot = Facts;
            Policy = new(Actor, Tenant, Reader);
        }
    }

    private sealed class ActorContext : ICurrentUser
    {
        public Guid? UserId { get; } = Guid.NewGuid();
        public Guid? SessionId { get; set; } = Guid.NewGuid();
        public string? Email => null;
        public SystemRole? SystemRole { get; set; }
        public bool IsAuthenticated { get; set; } = true;
    }

    private sealed class TenantContext : ICurrentTenant
    {
        public Guid TenantId { get; set; } = Guid.NewGuid();
        public bool IsAvailable => true;
        public string? TenantSlug => null;
        public bool IsPlatformScope { get; set; }
    }

    private sealed class AuthorityReader : IWorkspaceAdmissionAuthorityReader
    {
        public WorkspaceAdmissionAuthoritySnapshot? Snapshot { get; set; }
        public Action? BeforeReturn { get; set; }
        public int Calls { get; private set; }
        public (Guid TenantId, Guid WorkspaceId, Guid UserId, Guid SessionId, CancellationToken CancellationToken)
            LastRead { get; private set; }

        public Task<WorkspaceAdmissionAuthoritySnapshot?> ReadCurrentAsync(Guid tenantId, Guid workspaceId,
            Guid userId, Guid sessionId, CancellationToken cancellationToken)
        {
            Calls++;
            LastRead = (tenantId, workspaceId, userId, sessionId, cancellationToken);
            BeforeReturn?.Invoke();
            return Task.FromResult(Snapshot);
        }
    }
}

public sealed class WorkspaceAdmissionCredentialTests
{
    [Fact]
    public void IssuesIndependentCanonicalCredentialsAndSeparatesTheInviteHashNamespace()
    {
        var hasher = new Sha256TokenHasher();
        var credentials = new WorkspaceAdmissionCredentials(hasher);
        var first = credentials.Issue();
        var second = credentials.Issue();

        Assert.True(WorkspaceAdmissionCredentials.IsCanonicalToken(first.Token));
        Assert.True(WorkspaceAdmissionCredentials.IsCanonicalToken(second.Token));
        Assert.True(first.Token != second.Token);
        Assert.True(first.Hash != second.Hash);
        Assert.True(first.Hash != hasher.HashToken(first.Token));
        Assert.True(credentials.HashForLookup(first.Token) == first.Hash);
        Assert.True(credentials.Matches(first.Token, first.Hash));
        Assert.False(credentials.Matches(second.Token, first.Hash));
        Assert.Equal(nameof(WorkspaceAdmissionCredential), first.ToString());
        Assert.Equal("{}", JsonSerializer.Serialize(first));
    }

    [Fact]
    public void RejectsMalformedAndNoncanonicalCredentialsWithoutNormalizingThem()
    {
        var credentials = new WorkspaceAdmissionCredentials(new Sha256TokenHasher());
        var issued = credentials.Issue();
        foreach (var malformed in new[] { null, "", new string('A', 64), new string('g', 64),
                     new string('a', 63), new string('a', 65), issued.Token + " ", " " + issued.Token })
        {
            Assert.Null(credentials.HashForLookup(malformed));
            Assert.False(credentials.Matches(malformed, issued.Hash));
        }

        Assert.False(credentials.Matches(issued.Token, null));
        Assert.False(credentials.Matches(issued.Token, new string('G', 64)));
        Assert.False(credentials.Matches(issued.Token, new string('0', 63)));
    }
}
