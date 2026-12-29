using System.Text.Json;
using Coglatas.Application.Common;
using Coglatas.Application.Projects;
using Coglatas.Application.Tenancy;
using Coglatas.Domain.Enums;

namespace Coglatas.Tests.Projects;

public sealed class ProjectCreateInspectionTests
{
    private static readonly DateTimeOffset Now = DateTimeOffset.UnixEpoch;
    private static readonly ProjectCreateScope Scope = new(Guid.NewGuid(), Guid.NewGuid(), null, Guid.NewGuid(), Guid.NewGuid());
    private static readonly ProjectCreateInquiry Inquiry = new(
        Scope.TenantId, Scope.ActorId, Scope.WorkspaceId, Scope.GroupId, ProjectVisibility.Restricted);

    private static readonly ProjectCreateAuthority Facts = new(
        "account-secret", "workspace-secret", false, Scope, Guid.NewGuid(), WorkspaceRole.Admin,
        Guid.NewGuid(), GroupRole.Admin, "group-secret", null,
        [new(CapabilityKeys.ProjectCreate, Guid.NewGuid(), "grant-secret", Now, null, CapabilityScopeType.Tenant),
         new(CapabilityKeys.ProjectCreate, Guid.NewGuid(), "expired-secret", Now.AddHours(-1), Now, CapabilityScopeType.Workspace)], Now);

    private sealed class FixtureReader(ProjectCreateAuthority? facts) : IProjectCreateInspectionReader
    {
        public Task<ProjectCreateAuthority?> ReadAdmittedAsync(ProjectCreateInquiry inquiry, CancellationToken cancellationToken) =>
            Task.FromResult(facts);
    }

    private static Task<ProjectCreateExplanation> Inspect(ProjectCreateAuthority? facts) =>
        new ProjectCreateInspection(new FixtureReader(facts)).InspectAsync(Inquiry);

    [Fact]
    public async Task FixedRoleExplanationUsesCurrentPolicyAndNeverProjectsRawObservations()
    {
        var result = await Inspect(Facts);
        Assert.False(result.IsComplete);
        Assert.Equal(ProjectInspectionOutcome.Eligible, result.Outcome);
        Assert.Equal(Now, result.ObservedAtUtc);
        Assert.Equal<ProjectCreateSourceKind>([ProjectCreateSourceKind.WorkspaceRole, ProjectCreateSourceKind.BoundGroupRole,
            ProjectCreateSourceKind.TenantGrant], result.Creation);
        Assert.Equal<ProjectCreateSourceKind>([ProjectCreateSourceKind.WorkspaceRole], result.Visibility);
        var json = JsonSerializer.Serialize(result);
        Assert.DoesNotContain("secret", json, StringComparison.Ordinal);
        Assert.DoesNotContain(Scope.ActorId.ToString(), json, StringComparison.Ordinal);
        Assert.DoesNotContain(Facts.Grants[0].Id.ToString(), json, StringComparison.Ordinal);

        var revoked = await Inspect(Facts with { Grants = [] });
        Assert.Equal(ProjectInspectionOutcome.Eligible, revoked.Outcome);
        Assert.DoesNotContain(ProjectCreateSourceKind.TenantGrant, revoked.Creation);
        var demoted = await Inspect(Facts with { WorkspaceRole = WorkspaceRole.Member });
        Assert.Equal(ProjectInspectionOutcome.Denied, demoted.Outcome);
        Assert.Equal(ProjectInspectionReason.VisibilityRequired, demoted.Reason);
        Assert.Empty(demoted.Creation);
    }

    [Fact]
    public async Task FixedRoleInspectionMasksFailedAdmissionHiddenTargetsAndScopeSubstitutionIdentically()
    {
        var hidden = await Inspect(null);
        Assert.Equal(ProjectInspectionOutcome.Unavailable, hidden.Outcome);
        Assert.Null(hidden.ObservedAtUtc);
        Assert.Empty(hidden.Creation);
        Assert.Empty(hidden.Visibility);
        foreach (var changed in new[]
        {
            Facts with { Scope = Scope with { ActorId = Guid.NewGuid() } },
            Facts with { Scope = Scope with { TenantId = Guid.NewGuid() } },
            Facts with { Scope = Scope with { WorkspaceId = Guid.NewGuid() } },
            Facts with { Scope = Scope with { GroupId = null } },
            Facts with { Archived = true },
            Facts with { WorkspaceRevision = null },
            Facts with { AccountRevision = null },
            Facts with { SessionExpiresAtUtc = Now }
        })
            Assert.Equal(hidden, await Inspect(changed));
    }

    [Fact]
    public void AuthorityContributionFormattingOmitsSessionAndRevisionEvidence()
    {
        var scope = Scope with { SessionId = Guid.NewGuid() };
        var observed = Facts with { Scope = scope };
        Assert.Equal(nameof(ProjectCreateScope), scope.ToString());
        Assert.Equal(nameof(ProjectCreateGrant), observed.Grants[0].ToString());
        Assert.Equal(nameof(ProjectCreateAuthority), observed.ToString());
    }

    private readonly record struct StudioSeat(Guid Studio, Guid Seat);

    [Fact]
    public void AuthorityContributionCanRepresentAnIndependentStudioAssignment()
    {
        var origin = new StudioSeat(Guid.NewGuid(), Guid.NewGuid());
        var seat = new AuthorityContribution<StudioSeat>(Guid.NewGuid(), Guid.NewGuid(),
            origin, "scene.publish", "lease-1", Now, Now.AddMinutes(1));
        Assert.Equal(origin.Studio, seat.Origin.Studio);
        Assert.Equal(origin.Seat, seat.Origin.Seat);
        Assert.False(seat.ActiveAt(Now.AddTicks(-1)));
        Assert.True(seat.ActiveAt(Now));
        Assert.False(seat.ActiveAt(Now.AddMinutes(1)));
        Assert.NotEqual(seat, seat with { Revision = "lease-2" });
        Assert.NotEqual(seat, seat with { Origin = origin with { Seat = Guid.NewGuid() } });
        Assert.DoesNotContain("lease-1", seat.ToString(), StringComparison.Ordinal);
        Assert.False(default(AuthorityContribution<StudioSeat>).ActiveAt(Now));
    }
}
