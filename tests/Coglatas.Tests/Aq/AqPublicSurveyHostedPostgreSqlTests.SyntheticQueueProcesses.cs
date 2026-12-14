using System.Diagnostics;
using Coglatas.Domain.Entities;
using Coglatas.Tests.PostgreSql;
using Coglatas.Tests.TestInfrastructure;
using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace Coglatas.Tests.Aq;

public sealed partial class AqPublicSurveyHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task IndependentProductProcessesPreserveQueueCapacityAndReceiptAfterRestart() =>
        AssertIndependentProductProcessesAsync(secondQueueEnabled: true);

    [PostgreSqlFact]
    public Task MixedProductProcessesPreserveQueueCapacityAndReceiptAfterRestart() =>
        AssertIndependentProductProcessesAsync(secondQueueEnabled: false);

    [PostgreSqlFact]
    public Task MixedProductProcessesPreserveReceiptAfterBothOriginalProcessesStop() =>
        AssertIndependentProductProcessesAsync(secondQueueEnabled: false, stopBothOriginals: true);

    private static Task AssertIndependentProductProcessesAsync(bool secondQueueEnabled, bool stopBothOriginals = false) =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var survey = await SeedAsync(database, host, project, activity);
            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var target = await db.Set<SurveyTarget>().SingleAsync(row => row.Id == survey.TargetId);
            var campaign = await db.Set<SurveyCampaign>().SingleAsync(row => row.Id == target.CampaignId);
            campaign.SetPublication(campaign.VersionNo, true, true, new(1));
            await db.SaveChangesAsync();

            // The in-process fixture only seeds the disposable database.
            // Both competing submissions go through the actual Product Program
            // in separate OS processes, with separate Kestrel listeners and DI.
            var root = Directory.CreateTempSubdirectory("coglatas-aq-queue-process-");
            try
            {
                var web = ProductWebAssembly();
                var password = "SyntheticQueue!" + Guid.NewGuid().ToString("N");
                await using var first = await SyntheticQueueProcessHost.StartAsync(database, root.FullName, web, password, queueEnabled: true);
                await using var second = await SyntheticQueueProcessHost.StartAsync(database, root.FullName, web, password, queueEnabled: secondQueueEnabled);
                Assert.NotEqual(Environment.ProcessId, first.ProcessId);
                Assert.NotEqual(Environment.ProcessId, second.ProcessId);
                Assert.NotEqual(first.ProcessId, second.ProcessId);
                Assert.NotEqual(first.Address, second.Address);

                using var firstGuest = first.CreateGuest();
                using var secondGuest = second.CreateGuest();
                const string race = "independent-product-process";
                var winner = await AssertOneCapacityWinnerAsync(database, campaign.Id, firstGuest, secondGuest,
                    survey, survey, race);
                var committed = await CaptureReplayStateAsync(database, 1, survey.TargetId);

                // Preserve the existing first-host restart cases. For the
                // complete-stop case, retire the actual acknowledged winner
                // first, regardless of which admission route won.
                var firstWon = winner.Key == $"synthetic-{race}-race-A";
                Assert.True(firstWon || winner.Key == $"synthetic-{race}-race-B");
                var retireFirst = !stopBothOriginals || firstWon;
                var retired = retireFirst ? first : second;
                var survivor = retireFirst ? second : first;
                var survivorGuest = retireFirst ? secondGuest : firstGuest;
                await retired.StopAsync();
                using (var replay = await SubmitAsync(survivorGuest, survey.TargetCode, winner.Key, Payload(survey)))
                    Assert.Equal(winner.Receipt, await ReadMinimalReceiptAsync(replay));
                Assert.Equal(committed, await CaptureReplayStateAsync(database, 1, survey.TargetId));

                if (stopBothOriginals)
                {
                    // No original Product process is alive when the replacement
                    // starts. Only the shared durable database bridges the gap.
                    await survivor.StopAsync();
                    Assert.Equal(committed, await CaptureReplayStateAsync(database, 1, survey.TargetId));
                }

                await using var replacement = await SyntheticQueueProcessHost.StartAsync(database, root.FullName, web,
                    password, queueEnabled: retireFirst || secondQueueEnabled);
                Assert.NotEqual(Environment.ProcessId, replacement.ProcessId);
                if (!stopBothOriginals)
                    Assert.NotEqual(survivor.ProcessId, replacement.ProcessId);
                using var replacementGuest = replacement.CreateGuest();
                using (var replay = await SubmitAsync(replacementGuest, survey.TargetCode, winner.Key, Payload(survey)))
                    Assert.Equal(winner.Receipt, await ReadMinimalReceiptAsync(replay));
                using (var exhausted = await SubmitAsync(replacementGuest, survey.TargetCode,
                    "synthetic-process-new-intent", Payload(survey)))
                    await AssertCapacityExhaustedAsync(exhausted);
                Assert.Equal(committed, await CaptureReplayStateAsync(database, 1, survey.TargetId));
            }
            finally
            {
                root.Delete(recursive: true);
            }
        });

    private static string ProductWebAssembly()
    {
        var framework = new DirectoryInfo(AppContext.BaseDirectory);
        DirectoryInfo? root = framework;
        while (root is not null && !File.Exists(Path.Combine(root.FullName, "Coglatas.slnx")))
            root = root.Parent;
        if (root is null || framework.Parent is null)
            throw new InvalidOperationException("The AQ process fixture requires the current Product build checkout.");
        var web = Path.Combine(root.FullName, "src", "Coglatas.Web", "bin", framework.Parent.Name,
            framework.Name, "Coglatas.Web.dll");
        if (!File.Exists(web) || !File.Exists(Path.ChangeExtension(web, ".runtimeconfig.json")))
            throw new InvalidOperationException("The canonical Product Web build is unavailable.");
        return web;
    }

    private sealed class SyntheticQueueProcessHost(Process child, Uri address) : IAsyncDisposable
    {
        public int ProcessId => child.Id;
        public Uri Address => address;

        public HttpClient CreateGuest() => new(new HttpClientHandler
        {
            CookieContainer = new System.Net.CookieContainer(),
            AllowAutoRedirect = false,
            UseProxy = false,
        }) { BaseAddress = Address, Timeout = TimeSpan.FromSeconds(30) };

        public static async Task<SyntheticQueueProcessHost> StartAsync(string database, string root, string web,
            string password, bool queueEnabled)
        {
            // Only the migration harness's generated database may be passed to
            // the real Program with its synthetic startup seed enabled.
            const string prefix = "coglatas_taskv1_migration_";
            var name = new NpgsqlConnectionStringBuilder(database).Database;
            if (name is null || !name.StartsWith(prefix, StringComparison.Ordinal) ||
                !Guid.TryParseExact(name[prefix.Length..], "N", out _))
                throw new InvalidOperationException("AQ process fixture requires a disposable migrated database.");

            var directory = Directory.CreateDirectory(Path.Combine(root, Guid.NewGuid().ToString("N"))).FullName;
            var start = new ProcessStartInfo("dotnet")
            {
                WorkingDirectory = directory,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
            };
            start.ArgumentList.Add(web);
            start.Environment.Clear();
            foreach (var key in new[] { "PATH", "SystemRoot", "WINDIR", "TEMP", "TMP", "DOTNET_ROOT" })
            {
                if (Environment.GetEnvironmentVariable(key) is { } value)
                    start.Environment[key] = value;
            }
            foreach (var (key, value) in new Dictionary<string, string>
            {
                ["DOTNET_CLI_TELEMETRY_OPTOUT"] = "1",
                ["DOTNET_NOLOGO"] = "1",
                ["DOTNET_ENVIRONMENT"] = "Test",
                ["ASPNETCORE_ENVIRONMENT"] = "Test",
                ["ASPNETCORE_URLS"] = "http://127.0.0.1:0",
                ["ConnectionStrings__DefaultConnection"] = database,
                ["Tenancy__AppMode"] = "SaaS",
                ["Tenancy__TenantResolutionStrategy"] = "HeaderForDevelopmentOnly",
                ["Tenancy__AllowDevelopmentHeaderTenantResolution"] = "true",
                ["Tenancy__SeedOnStartup"] = "false",
                ["Security__CookieSecurePolicy"] = "SameAsRequest",
                ["Security__RequireHttps"] = "false",
                ["Security__EnableHsts"] = "false",
                ["Security__EnableRateLimiting"] = "false",
                ["Security__EnableCsrfProtection"] = "true",
                ["Security__EvaluationMode"] = "Disabled",
                ["FileStorage__Provider"] = "LocalFileSystem",
                ["FileStorage__RootPath"] = Path.Combine(directory, "files"),
                ["FileStorage__AllowedExtensions__0"] = ".txt",
                ["FileStorage__AllowedContentTypes__0"] = "text/plain",
                ["DataProtection__KeysPath"] = Path.Combine(directory, "keys"),
                ["BrowserSmokeSeed__Enabled"] = "true",
                ["BrowserSmokeSeed__Email"] = "aq-queue-process@example.test",
                ["BrowserSmokeSeed__Password"] = password,
                ["AQ__EnablePublicSurveys"] = "true",
                ["AQ__SyntheticSubmissionQueue"] = queueEnabled ? "true" : "false",
                ["AQ__SyntheticSubmissionRouteObservation"] = "true",
                ["Realtime__DispatcherPollSeconds"] = "600",
                ["TaskDeadlineDigest__PollSeconds"] = "600",
                ["AnnouncementPublisher__PollSeconds"] = "600",
                ["Logging__LogLevel__Default"] = "Warning",
                ["Logging__LogLevel__Microsoft.Hosting.Lifetime"] = "Information",
            }) start.Environment[key] = value;

            var listening = new TaskCompletionSource<Uri>(TaskCreationOptions.RunContinuationsAsynchronously);
            var process = new Process { StartInfo = start };
            process.OutputDataReceived += (_, args) =>
            {
                const string marker = "Now listening on: ";
                var index = args.Data?.IndexOf(marker, StringComparison.Ordinal) ?? -1;
                if (index >= 0 &&
                    Uri.TryCreate(args.Data![(index + marker.Length)..].Trim(), UriKind.Absolute, out var bound) &&
                    bound is { Scheme: "http", Host: "127.0.0.1", Port: > 0 })
                    listening.TrySetResult(bound);
            };
            // Drain both pipes; never forward raw child logs, credentials,
            // request contents, database connection strings or identities.
            process.ErrorDataReceived += (_, _) => { };
            var started = false;
            try
            {
                started = process.Start();
                if (!started) throw new InvalidOperationException("AQ Product process did not start.");
                process.BeginOutputReadLine();
                process.BeginErrorReadLine();
                var ready = listening.Task.WaitAsync(TimeSpan.FromSeconds(90));
                var exited = process.WaitForExitAsync();
                if (await Task.WhenAny(ready, exited) == exited)
                    throw new InvalidOperationException("AQ Product process exited before readiness; exit=" + process.ExitCode);
                return new SyntheticQueueProcessHost(process, await ready);
            }
            catch
            {
                try
                {
                    if (started)
                        await OwnedChildProcessShutdown.StopAsync(process, TimeSpan.FromSeconds(10));
                }
                finally
                {
                    process.Dispose();
                }
                throw;
            }
        }

        public Task StopAsync() => OwnedChildProcessShutdown.StopAsync(child, TimeSpan.FromSeconds(10));

        public async ValueTask DisposeAsync()
        {
            try { await StopAsync(); }
            finally { child.Dispose(); }
        }
    }
}
