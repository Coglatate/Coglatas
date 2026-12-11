using System.Net;
using Coglatas.Tests.PostgreSql;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace Coglatas.Tests.Aq;

public sealed partial class AqPublicSurveyHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task PublicActivationSwitchDeniesKnownEntriesAndPreservesCommittedReceipts() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            const string flag = "AQ:EnablePublicSurveys";
            const string originalKey = "synthetic-activation-original";
            const string deniedKey = "synthetic-activation-denied";
            var configuration = host.Services.GetRequiredService<IConfiguration>();
            var fixture = await SeedAsync(database, host, project, activity);
            var programRoute = $"/api/v1/public/events/{fixture.ProgramCode}/presentations";
            var formRoute = SurveyRoute + fixture.TargetCode;
            var payload = Payload(fixture);
            using var guest = AqPostgreSqlScenario.CreateGuestClient(host);

            async Task AssertPublishedEntryAsync()
            {
                using var program = await GetDataAsync(guest, programRoute);
                var entry = Assert.Single(program.RootElement.GetProperty("data").GetProperty("presentations").EnumerateArray());
                Assert.Equal(fixture.TargetCode, entry.GetProperty("surveyEntryRef").GetString());
                using var form = await GetDataAsync(guest, formRoute);
                Assert.Equal(fixture.VersionRef, form.RootElement.GetProperty("data").GetProperty("versionRef").GetString());
            }

            async Task AssertClosedAsync(string key)
            {
                foreach (var route in new[] { programRoute, formRoute })
                {
                    using var denied = await guest.GetAsync(route);
                    await AssertErrorAsync(denied, HttpStatusCode.NotFound, "NotFound");
                    Assert.True(denied.Headers.CacheControl?.NoStore is true);
                }

                using var submission = await SubmitAsync(guest, fixture.TargetCode, key, payload);
                await AssertErrorAsync(submission, HttpStatusCode.NotFound, "NotFound");
                Assert.True(submission.Headers.CacheControl?.NoStore is true);
            }

            Assert.True(configuration.GetValue<bool>(flag));
            await AssertPublishedEntryAsync();
            var empty = await CaptureReplayStateAsync(database, 0, fixture.TargetId);
            foreach (var disabled in new string?[] { null, "false" })
            {
                configuration[flag] = disabled;
                Assert.False(configuration.GetValue<bool>(flag));
                await AssertClosedAsync(originalKey);
                Assert.Equal(empty, await CaptureReplayStateAsync(database, 0, fixture.TargetId));
            }

            configuration[flag] = "true";
            await AssertPublishedEntryAsync();
            using var accepted = await SubmitAsync(guest, fixture.TargetCode, originalKey, payload);
            var receipt = await ReadMinimalReceiptAsync(accepted);
            var committed = await CaptureReplayStateAsync(database, 1, fixture.TargetId);

            foreach (var disabled in new string?[] { "false", null })
            {
                configuration[flag] = disabled;
                Assert.False(configuration.GetValue<bool>(flag));
                await AssertClosedAsync(originalKey);
                await AssertClosedAsync(deniedKey);
                Assert.Equal(committed, await CaptureReplayStateAsync(database, 1, fixture.TargetId));
            }

            configuration[flag] = "true";
            await AssertPublishedEntryAsync();
            using var replay = await SubmitAsync(guest, fixture.TargetCode, originalKey, payload);
            Assert.Equal(receipt, await ReadMinimalReceiptAsync(replay));
            Assert.Equal(committed, await CaptureReplayStateAsync(database, 1, fixture.TargetId));
        });
}
