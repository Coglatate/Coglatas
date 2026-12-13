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

            async Task AssertPublishedEntryAsync(HttpClient client)
            {
                using var program = await GetDataAsync(client, programRoute);
                var entry = Assert.Single(program.RootElement.GetProperty("data").GetProperty("presentations").EnumerateArray());
                Assert.Equal(fixture.TargetCode, entry.GetProperty("surveyEntryRef").GetString());
                using var form = await GetDataAsync(client, formRoute);
                Assert.Equal(fixture.VersionRef, form.RootElement.GetProperty("data").GetProperty("versionRef").GetString());
            }

            async Task AssertClosedAsync(HttpClient client, string key)
            {
                foreach (var route in new[] { programRoute, formRoute })
                {
                    using var denied = await client.GetAsync(route);
                    await AssertErrorAsync(denied, HttpStatusCode.NotFound, "NotFound");
                    Assert.True(denied.Headers.CacheControl?.NoStore is true);
                }

                using var submission = await SubmitAsync(client, fixture.TargetCode, key, payload);
                await AssertErrorAsync(submission, HttpStatusCode.NotFound, "NotFound");
                Assert.True(submission.Headers.CacheControl?.NoStore is true);
            }

            Assert.True(configuration.GetValue<bool>(flag));
            await AssertPublishedEntryAsync(guest);
            var empty = await CaptureReplayStateAsync(database, 0, fixture.TargetId);
            string?[] disabledBeforeAcceptance = [null, "false"];
            foreach (var disabled in disabledBeforeAcceptance)
            {
                configuration[flag] = disabled;
                Assert.False(configuration.GetValue<bool>(flag));
                await AssertClosedAsync(guest, originalKey);
                Assert.Equal(empty, await CaptureReplayStateAsync(database, 0, fixture.TargetId));
            }

            configuration[flag] = "true";
            await AssertPublishedEntryAsync(guest);
            using var accepted = await SubmitAsync(guest, fixture.TargetCode, originalKey, payload);
            var receipt = await ReadMinimalReceiptAsync(accepted);
            var committed = await CaptureReplayStateAsync(database, 1, fixture.TargetId);

            string?[] disabledAfterAcceptance = ["false", null];
            foreach (var disabled in disabledAfterAcceptance)
            {
                configuration[flag] = disabled;
                Assert.False(configuration.GetValue<bool>(flag));
                await AssertClosedAsync(guest, originalKey);
                await AssertClosedAsync(guest, deniedKey);
                Assert.Equal(committed, await CaptureReplayStateAsync(database, 1, fixture.TargetId));
            }

            configuration[flag] = "true";
            await AssertPublishedEntryAsync(guest);
            using var replay = await SubmitAsync(guest, fixture.TargetCode, originalKey, payload);
            Assert.Equal(receipt, await ReadMinimalReceiptAsync(replay));
            Assert.Equal(committed, await CaptureReplayStateAsync(database, 1, fixture.TargetId));
        });
}
