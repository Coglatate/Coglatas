using Coglatas.Domain.Entities;

namespace Coglatas.Tests.Auth;

public sealed class SharedRegistrationLinkTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 14, 0, 0, 0, TimeSpan.Zero);

    [Theory]
    [InlineData(0, 7)]
    [InlineData(501, 7)]
    [InlineData(5, 0)]
    [InlineData(5, 31)]
    public void RefusesInvalidSettings(int limit, int days) =>
        Assert.Null(SharedRegistrationLink.Create(Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(),
            new string('A', 64), limit, days, Now));

    [Fact]
    public void SettingsRespectConsumedCapacityAndExactVersions()
    {
        var link = Create(2, 7);
        Assert.True(link.TryConsume(Now));
        Assert.True(link.TryConsume(Now));
        Assert.False(link.TryConsume(Now));
        Assert.False(link.TryChangeSettings(1, 10, 10, Now));
        Assert.False(link.TryChangeSettings(link.VersionNo, 1, 10, Now));
        Assert.True(link.TryChangeSettings(link.VersionNo, 3, 10, Now.AddDays(1)));
        Assert.Equal(Now.AddDays(11), link.ExpiresAtUtc);
        Assert.Equal(2, link.RegistrationCount);
        Assert.True(link.TryConsume(Now.AddDays(1)));
        Assert.False(link.TryConsume(Now.AddDays(1)));
    }

    [Fact]
    public void ClosedLinksCannotBeReopenedAndExpiryIsExclusive()
    {
        var expired = Create(5, 1);
        Assert.False(expired.TryConsume(Now.AddDays(1)));
        Assert.False(expired.TryChangeSettings(expired.VersionNo, 10, 10, Now.AddDays(1)));
        var revoked = Create(5, 1);
        Assert.True(revoked.TryRevoke(revoked.VersionNo, Now));
        Assert.False(revoked.TryRevoke(revoked.VersionNo, Now));
        Assert.False(revoked.TryConsume(Now));
        Assert.False(revoked.TryChangeSettings(revoked.VersionNo, 10, 10, Now));
    }

    [Fact]
    public void OwnSurveyPolicyIsOptInAndVersionedWithoutResettingCapacity()
    {
        var link = Create(5, 7);
        Assert.False(link.EnableOwnSurveyAuthoring);
        Assert.True(link.TryConsume(Now));
        Assert.False(link.TryChangeSettings(1, 6, 7, Now, true));
        Assert.False(link.EnableOwnSurveyAuthoring);
        Assert.True(link.TryChangeSettings(link.VersionNo, 6, 7, Now, true));
        Assert.True(link.EnableOwnSurveyAuthoring);
        Assert.True(link.TryChangeSettings(link.VersionNo, 7, 7, Now));
        Assert.True(link.EnableOwnSurveyAuthoring);
        Assert.True(link.TryChangeSettings(link.VersionNo, 7, 7, Now, false));
        Assert.False(link.EnableOwnSurveyAuthoring);
        Assert.Equal(1, link.RegistrationCount);
        Assert.True(link.TryRevoke(link.VersionNo, Now));
        Assert.False(link.TryChangeSettings(link.VersionNo, 7, 7, Now, true));
        Assert.False(link.EnableOwnSurveyAuthoring);
    }

    private static SharedRegistrationLink Create(int limit, int days) =>
        SharedRegistrationLink.Create(Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(),
            new string('A', 64), limit, days, Now)!;
}
