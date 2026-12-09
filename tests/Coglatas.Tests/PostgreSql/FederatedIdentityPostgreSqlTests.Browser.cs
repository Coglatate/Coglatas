using System.Diagnostics;
using System.Security.Cryptography;
using Coglatas.Web;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Tests.PostgreSql;

public sealed partial class FederatedIdentityPostgreSqlTests
{
    // This harness is intentionally verification-branch-only. It requires the
    // production Angular build, two installed browser engines and a loopback
    // hosts entry. Missing inputs are a failure, not a skipped browser result.
    [PostgreSqlFact]
    public async Task HostedGoogleOidcAngularBrowserJourneys()
    {
        var root = Environment.GetEnvironmentVariable("COGLATAS_OIDC_BROWSER_ROOT");
        Assert.False(string.IsNullOrWhiteSpace(root));
        var repository = Path.GetFullPath(root!);
        var webRoot = Path.Combine(repository, "frontend", "dist", "coglatas-web");
        Assert.True(AngularSpaFallback.HasAngularBuild(webRoot));

        foreach (var engine in new[] { "chromium", "webkit" })
        {
            await WithDatabase(async database =>
            {
                var invite = Convert.ToHexString(RandomNumberGenerator.GetBytes(32)).ToLowerInvariant();
                var control = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
                var graph = await SeedAsync(database, now: DateTimeOffset.UtcNow, browserInvite: invite);
                await using var host = await OidcTestHost.CreateAsync(database, graph, new BrowserFixture(webRoot, control));
                await ExecuteBrowserJourneyAsync(repository, engine, invite, control);

                await using var verify = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                var user = await verify.Users.SingleAsync(item => item.NormalizedEmail == InviteEmail.ToUpperInvariant());
                Assert.Empty(user.PasswordHash);
                Assert.Equal(1L, await CountLinksAsync(database));
                Assert.Single(await verify.TenantUsers.Where(item => item.UserId == user.Id).ToListAsync());
                Assert.Single(await verify.WorkspaceMembers.Where(item => item.UserId == user.Id).ToListAsync());
                Assert.NotNull((await verify.Invites.SingleAsync(item => item.Id == graph.Invite.Id)).AcceptedAt);
                var sessions = await verify.Sessions.Where(item => item.UserId == user.Id).ToListAsync();
                Assert.Equal(2, sessions.Count);
                Assert.Single(sessions, item => item.RevokedAt.HasValue);
                Assert.All(sessions, item => Assert.Equal(graph.ConnectionId, item.FederatedConnectionId));
                Assert.Equal(3, host.Provider.ExchangeCount); // no-invite denial, JIT, returning login
                Console.WriteLine($"OIDC_BROWSER_QUALIFIED {engine}");
            });
        }
    }

    private static async Task ExecuteBrowserJourneyAsync(string root, string engine, string invite, string control)
    {
        var info = new ProcessStartInfo("node")
        {
            WorkingDirectory = root,
            UseShellExecute = false,
            RedirectStandardOutput = true,
            RedirectStandardError = true
        };
        info.ArgumentList.Add(Path.Combine(root, "tests", "ui", "google-oidc-browser-verification.mjs"));
        info.Environment["OIDC_BROWSER_ENGINE"] = engine;
        info.Environment["OIDC_BROWSER_INVITE"] = invite;
        info.Environment["OIDC_BROWSER_CONTROL"] = control;
        // Never send fixture values through the command line, logs or trace files.
        using var process = Process.Start(info) ?? throw new InvalidOperationException("Browser process could not start.");
        var outputTask = process.StandardOutput.ReadToEndAsync();
        var errorTask = process.StandardError.ReadToEndAsync();
        using var timeout = new CancellationTokenSource(TimeSpan.FromMinutes(3));
        try
        {
            await process.WaitForExitAsync(timeout.Token);
        }
        catch (OperationCanceledException)
        {
            if (!process.HasExited)
                process.Kill(entireProcessTree: true);
            await process.WaitForExitAsync();
            throw new TimeoutException($"OIDC browser journey exceeded its deadline: {engine}.");
        }

        var output = await outputTask;
        _ = await errorTask; // Do not publish raw browser diagnostics or URLs.
        var stages = output.Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Where(line => line is "stage:launch" or "stage:no-invite" or "stage:invite" or
                "stage:logout" or "stage:returning" or "stage:complete").ToArray();
        Assert.True(process.ExitCode == 0, $"Browser qualification failed for {engine}; last stage: {stages.LastOrDefault() ?? "none"}.");
        Assert.Equal("stage:complete", stages.LastOrDefault());
    }

    private sealed record BrowserFixture(string WebRoot, string Control);
    private sealed record BrowserGrant(string Nonce, string Challenge);
}
