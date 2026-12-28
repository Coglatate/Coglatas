using System.Net;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Forms.PublicSurveys;
using Coglatas.Domain.Entities;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Coglatas.Tests.PostgreSql;
using AdmissionHost = Coglatas.Tests.PostgreSql.ConversationAdmissionHostedHttpTests.AdmissionHost;

namespace Coglatas.Tests.Aq;

public sealed partial class AqPublicSurveyHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task SyntheticAttemptExpiryAndRotationPreserveEligibleCommittedReplay() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                var clock = new AttemptClock();
                var settings = new Dictionary<string, string?> {
                    ["AQ:EnablePublicSurveys"] = "true", ["AQ:EnableSyntheticAttemptReferences"] = "true",
                };
                await using var host = await AdmissionHost.CreateAsync(database, configurationOverrides: settings,
                    clock: clock, environmentName: "Test");
                var (project, activity) = await AqPostgreSqlScenario.SeedEventAsync(database, host);
                var survey = await SeedAsync(database, host, project, activity);
                using var guest = AqPostgreSqlScenario.CreateGuestClient(host);
                var route = SurveyRoute + survey.TargetCode;
                using var legacy = await GetDataAsync(guest, route);
                Assert.False(legacy.RootElement.GetProperty("data").TryGetProperty("attempt", out _));

                var optIn = route + "?attemptProtocol=1";
                using var opted = await GetDataAsync(guest, optIn);
                var attempt = opted.RootElement.GetProperty("data").GetProperty("attempt");
                var reference = attempt.GetProperty("reference").GetString();
                var expires = attempt.GetProperty("expiresAtUtc").GetDateTimeOffset();
                Assert.False(string.IsNullOrEmpty(reference));
                Assert.Equal(1, attempt.GetProperty("orderAlgorithmVersion").GetInt32());
                Assert.Equal(clock.UtcNow.AddHours(2), expires);

                var input = Payload(survey) with { AttemptReference = reference };
                using var committed = await SubmitAsync(guest, survey.TargetCode, "attempt-hosted-commit", input);
                var receipt = await ReadMinimalReceiptAsync(committed);
                var afterCommit = await CaptureReplayStateAsync(database, 1, survey.TargetId);

                var replacementCode = await RotateAttemptEntryAsync(database, host, survey);
                using (var revoked = await SubmitAsync(guest, survey.TargetCode, "attempt-hosted-commit", input))
                    await AssertErrorAsync(revoked, HttpStatusCode.NotFound, "NotFound");
                using (var mismatched = await SubmitAsync(guest, replacementCode, "attempt-wrong-generation", input))
                    await AssertErrorAsync(mismatched, HttpStatusCode.Conflict, "InvalidStateTransition");

                using var replacement = await GetDataAsync(guest, SurveyRoute + replacementCode + "?attemptProtocol=1");
                var replacementAttempt = replacement.RootElement.GetProperty("data").GetProperty("attempt");
                var replacementInput = input with { AttemptReference = replacementAttempt.GetProperty("reference").GetString() };
                var repinned = await StopAndRotateAsync(database, host, survey with { TargetCode = replacementCode },
                    retainEntry: true);
                Assert.Equal(replacementCode, repinned);
                using var current = await GetDataAsync(guest, SurveyRoute + replacementCode);
                var currentForm = current.RootElement.GetProperty("data");
                var currentInput = replacementInput with { VersionRef = currentForm.GetProperty("versionRef").GetString()!,
                    SchemaDigest = currentForm.GetProperty("schemaDigest").GetString()! };
                using (var mismatched = await SubmitAsync(guest, replacementCode, "attempt-wrong-publication", currentInput))
                    await AssertErrorAsync(mismatched, HttpStatusCode.Conflict, "InvalidStateTransition");

                clock.UtcNow = expires;
                using (var replay = await SubmitAsync(guest, replacementCode, "attempt-hosted-commit", input))
                    Assert.Equal(receipt, await ReadMinimalReceiptAsync(replay));
                Assert.Equal(afterCommit, await CaptureReplayStateAsync(database, 1, survey.TargetId));
                clock.UtcNow = expires.AddHours(22);
                using (var expiredReplay = await SubmitAsync(guest, replacementCode, "attempt-hosted-commit", input))
                    await AssertErrorAsync(expiredReplay, HttpStatusCode.Conflict, "InvalidStateTransition");
            });

    private static async Task<string> RotateAttemptEntryAsync(string database, AdmissionHost host, SeededSurvey survey)
    {
        await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
        await using var transaction = await db.Database.BeginTransactionAsync();
        var old = await db.Set<SurveyPublicCode>().SingleAsync(row => row.SurveyTargetId == survey.TargetId);
        old.Revoke(DateTimeOffset.UtcNow);
        await db.SaveChangesAsync();
        var target = await db.Set<SurveyTarget>().SingleAsync(row => row.Id == survey.TargetId);
        var code = Guid.NewGuid().ToString("N");
        var codec = host.Services.GetRequiredService<IAqPublicProjectionCodec>();
        db.Add(SurveyPublicCode.ForTarget(target, AqPublicSurveyService.Hash(code), codec.ProtectEntry(code)));
        await db.SaveChangesAsync();
        await transaction.CommitAsync();
        return code;
    }

    private sealed class AttemptClock : IClock
    {
        public DateTimeOffset UtcNow { get; set; } = DateTimeOffset.UtcNow;
    }
}
