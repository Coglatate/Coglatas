using Coglatas.Application.Projects;
using Coglatas.Application.Tenancy;
using Coglatas.Domain.Enums;

namespace Coglatas.Tests.Projects;

[Trait("Scope", "WPC02C")]
public sealed class Wpc02CCanonicalProjectCreateAuthorityTests
{
    [Theory]
    [InlineData(CapabilityKeys.ProjectCreate, "CapabilityDenied")]
    [InlineData(CapabilityKeys.ProjectVisibilityManage, "CapabilityDenied")]
    [InlineData("session", "AuthenticationRequired")]
    public void FinalDecisionRejectsExpiryEqualityForEveryRequiredPath(string expiring, string expected)
    {
        var start = new DateTimeOffset(2026, 12, 29, 0, 0, 0, TimeSpan.Zero);
        var deadline = start.AddMinutes(1);
        DateTimeOffset End(string path) => path == expiring ? deadline : deadline.AddHours(1);
        ProjectCreateGrant Grant(string key) => new(key, Guid.NewGuid(), "original", start, End(key));
        var initial = new ProjectCreateAuthority("account", "workspace", false, false, null, End("session"),
            [Grant(CapabilityKeys.ProjectCreate), Grant(CapabilityKeys.ProjectVisibilityManage)], start);

        var before = initial with { ObservedAtUtc = deadline.AddMicroseconds(-1) };
        var at = initial with { ObservedAtUtc = deadline };
        Assert.Null(before.CheckAgainst(initial, ProjectVisibility.Restricted));
        Assert.Equal(expected, at.CheckAgainst(initial, ProjectVisibility.Restricted)?.Code);
        if (expiring == CapabilityKeys.ProjectVisibilityManage)
            Assert.Null(at.CheckAgainst(initial, ProjectVisibility.MembersOnly));
    }
}
