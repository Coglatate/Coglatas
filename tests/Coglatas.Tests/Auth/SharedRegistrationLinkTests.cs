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

    [Theory]
    [InlineData(-1, true)]
    [InlineData(0, false)]
    [InlineData(1, false)]
    public void ExpiryUsesTheSameInstantAcrossOffsetsAndDoesNotConsumeCapacityOnDenial(
        long ticksFromExpiry, bool expected)
    {
        // One day after issuance crosses from February 29 into March in UTC.
        var issued = new DateTimeOffset(2028, 2, 29, 0, 0, 0, TimeSpan.Zero);
        var expiry = new DateTimeOffset(2028, 3, 1, 0, 0, 0, TimeSpan.Zero);
        var link = Assert.IsType<SharedRegistrationLink>(SharedRegistrationLink.Create(
            Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), new string('A', 64), 2, 1,
            issued.ToOffset(TimeSpan.FromHours(9))));

        Assert.Equal(expiry, link.ExpiresAtUtc);
        Assert.Equal(TimeSpan.Zero, link.ExpiresAtUtc.Offset);
        var attempt = expiry.AddTicks(ticksFromExpiry);
        Assert.Equal(expected, link.CanRegister(attempt));
        Assert.Equal(expected, link.TryConsume(attempt.ToOffset(TimeSpan.FromHours(-8))));
        Assert.Equal(expected ? 1 : 0, link.RegistrationCount);
        Assert.Equal(expected ? 2L : 1L, link.VersionNo);
    }

    [Fact]
    public void ExpiryDistinguishesTheTwoInstantsInARepeatedLocalHour()
    {
        var issued = new DateTimeOffset(2026, 10, 31, 6, 0, 0, TimeSpan.Zero);
        var expiry = new DateTimeOffset(2026, 11, 1, 6, 0, 0, TimeSpan.Zero);
        var firstOccurrence = new DateTimeOffset(2026, 11, 1, 1, 30, 0, TimeSpan.FromHours(-4));
        var secondOccurrence = new DateTimeOffset(2026, 11, 1, 1, 30, 0, TimeSpan.FromHours(-5));
        var link = Assert.IsType<SharedRegistrationLink>(SharedRegistrationLink.Create(
            Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), new string('A', 64), 2, 1, issued));

        Assert.Equal(expiry, link.ExpiresAtUtc);
        Assert.True(link.CanRegister(firstOccurrence));
        Assert.True(link.TryConsume(firstOccurrence));
        Assert.False(link.CanRegister(secondOccurrence));
        Assert.False(link.TryConsume(secondOccurrence));
        Assert.Equal(1, link.RegistrationCount);
        Assert.Equal(2L, link.VersionNo);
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
