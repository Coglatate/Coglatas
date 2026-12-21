using System.Text.Json;
using Coglatas.Domain.Entities;

namespace Coglatas.Tests.Auth;

public sealed class SharedRegistrationReplayTests
{
    private static readonly ReplayFixture Fixture = LoadFixture();

    public static IEnumerable<object[]> SequenceRepresentations() =>
        from sequence in Fixture.Sequences
        from offsetMinutes in new[] { 0, -210, 345 }
        select new object[] { sequence.Name, offsetMinutes };

    public static IEnumerable<object[]> StaleEditCases()
    {
        foreach (var sequence in Fixture.Sequences)
        {
            for (var index = 1; index < sequence.Actions.Length; index++)
            {
                if (sequence.Actions[index - 1].Version > 1)
                    yield return [sequence.Name, index];
            }
        }
    }

    [Theory]
    [MemberData(nameof(SequenceRepresentations))]
    public void SharedRegistrationReplaysVersionedStateSequence(string sequenceName, int offsetMinutes) =>
        Replay(sequenceName, offsetMinutes, staleEditBeforeAction: null);

    [Theory]
    [MemberData(nameof(StaleEditCases))]
    public void InsertingAStaleEditPreservesTheRestOfTheSequence(string sequenceName, int staleEditBeforeAction) =>
        Replay(sequenceName, offsetMinutes: 0, staleEditBeforeAction);

    private static void Replay(string sequenceName, int offsetMinutes, int? staleEditBeforeAction)
    {
        var sequence = Assert.Single(Fixture.Sequences, sequence => sequence.Name == sequenceName);
        var inputOffset = TimeSpan.FromMinutes(offsetMinutes);
        var issuedAt = Fixture.IssuedAtUtc.ToOffset(inputOffset);
        var link = Assert.IsType<SharedRegistrationLink>(SharedRegistrationLink.Create(
            Guid.Parse("10000000-0000-4000-8000-000000000001"),
            Guid.Parse("10000000-0000-4000-8000-000000000002"),
            Guid.Parse("10000000-0000-4000-8000-000000000003"), new string('A', 64),
            Fixture.InitialLimit, Fixture.InitialValidityDays, issuedAt));
        Assert.True(Fixture.IssuedAtUtc.EqualsExact(link.IssuedAtUtc));

        for (var index = 0; index < sequence.Actions.Length; index++)
        {
            var action = sequence.Actions[index];
            var now = issuedAt.AddHours(action.ElapsedHours);
            var context = $"Fixture v{Fixture.Version}, {sequenceName}, offset {inputOffset}, action {index + 1} ({action.Operation})";
            if (index == staleEditBeforeAction)
            {
                var previous = sequence.Actions[index - 1];
                var unchanged = Observe(link, accepted: false);
                var editAccepted = link.TryChangeSettings(previous.Version - 1, Fixture.InitialLimit + 3, 3, now);
                var afterEdit = Observe(link, editAccepted);
                Assert.True(unchanged == afterEdit,
                    $"{context}, inserted stale edit: expected {unchanged}, observed {afterEdit}.");
            }

            var accepted = action.Operation switch
            {
                "consume" => link.TryConsume(now),
                "edit" => link.TryChangeSettings(action.ExpectedVersion, action.NewLimit, action.ValidityDays, now),
                "revoke" => link.TryRevoke(action.ExpectedVersion, now),
                _ => throw new InvalidDataException($"Unknown replay operation {action.Operation}."),
            };
            var observed = Observe(link, accepted);
            var expected = new Observation(action.Accepted, action.Count, action.Version, action.Limit,
                Fixture.IssuedAtUtc.AddHours(action.ExpiryHour),
                action.RevocationHour is { } revocationHour ? Fixture.IssuedAtUtc.AddHours(revocationHour) : null);

            Assert.True(expected.ExpiresAtUtc.EqualsExact(observed.ExpiresAtUtc));
            if (expected.RevokedAtUtc is { } expectedRevocation && observed.RevokedAtUtc is { } observedRevocation)
                Assert.True(expectedRevocation.EqualsExact(observedRevocation));

            Assert.True(expected == observed,
                $"{context}: expected {expected}; observed {observed}.");
        }
    }

    private static Observation Observe(SharedRegistrationLink link, bool accepted) =>
        new(accepted, link.RegistrationCount, link.VersionNo, link.RegistrationLimit, link.ExpiresAtUtc, link.RevokedAtUtc);

    private static ReplayFixture LoadFixture()
    {
        var path = Path.Combine(AppContext.BaseDirectory, "Auth", "Fixtures", "shared-registration-replay-v1.json");
        var fixture = JsonSerializer.Deserialize<ReplayFixture>(File.ReadAllText(path), JsonSerializerOptions.Web);
        return fixture is { Version: 1, Sequences.Length: > 0 }
            ? fixture
            : throw new InvalidDataException("Unsupported or empty shared registration replay fixture.");
    }

    private sealed record ReplayFixture(int Version, DateTimeOffset IssuedAtUtc, int InitialLimit,
        int InitialValidityDays, ReplaySequence[] Sequences);

    private sealed record ReplaySequence(string Name, ReplayAction[] Actions);

    private sealed record ReplayAction(string Operation, int ElapsedHours, long ExpectedVersion, int NewLimit,
        int ValidityDays, bool Accepted, int Count, long Version, int Limit, int ExpiryHour, int? RevocationHour);

    private sealed record Observation(bool Accepted, int Count, long Version, int Limit, DateTimeOffset ExpiresAtUtc,
        DateTimeOffset? RevokedAtUtc);
}
