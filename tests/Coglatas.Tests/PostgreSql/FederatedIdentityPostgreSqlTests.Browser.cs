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

    private static async Task ExecuteBrowserJourneyAsync(string root, string engine, string invite, string control, string? realtimeMode = null, string? tlsFixtureFingerprint = null)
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
        info.Environment["OIDC_BROWSER_REALTIME_MODE"] = realtimeMode ?? "none";
        info.Environment["OIDC_BROWSER_TLS_FIXTURE_FINGERPRINT"] = tlsFixtureFingerprint ?? "";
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
        var lines = output.Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        var stages = lines.Where(line => line is "stage:launch" or "stage:no-invite" or
            "stage:no-invite-page-created" or "stage:no-invite-login-loaded" or
            "stage:no-invite-csp-verified" or "stage:no-invite-button-clicked" or
            "stage:no-invite-generic-error" or "stage:no-invite-anonymous-confirmed" or
            "stage:invite" or "stage:logout" or "stage:returning" or
            "stage:realtime-authenticated" or "stage:realtime-page-created" or "stage:realtime-page-loaded" or
            "stage:realtime-library-loaded" or "stage:realtime-csrf-ready" or "stage:realtime-subscribe-returned" or
            "stage:realtime-connected" or "stage:realtime-positive" or
            "stage:realtime-revoked" or "stage:realtime-closed" or
            "stage:facade-page-loaded" or "stage:facade-connected" or "stage:facade-positive" or
            "stage:facade-revoked" or "stage:facade-socket-closed" or "stage:facade-status-response" or
            "stage:facade-status-observed" or "stage:facade-cleared" or
            "stage:complete").ToArray();
        var diagnostics = lines.Where(IsSafeBrowserDiagnostic).TakeLast(24);
        Assert.True(process.ExitCode == 0,
            $"Browser qualification failed for {engine}; last stage: {stages.LastOrDefault() ?? "none"}; observations: {string.Join(", ", diagnostics)}.");
        Assert.Equal("stage:complete", stages.LastOrDefault());
    }

    private static bool IsSafeBrowserDiagnostic(string value)
    {
        if (value is "diagnostic:provider-request" or "diagnostic:provider-fulfilled" or
            "diagnostic:provider-handler-failed" or "diagnostic:correlation-cookie-present" or
            "diagnostic:correlation-cookie-absent" or "diagnostic:nonce-cookie-present" or
            "diagnostic:nonce-cookie-absent" or "diagnostic:start-request-failed" or
            "diagnostic:callback-request-failed" or "diagnostic:login-request-failed" or
            "diagnostic:page-error" or "diagnostic:error-timeout" or
            "diagnostic:error-assertion" or "diagnostic:error-other" or
            "diagnostic:realtime-start-negotiate" or "diagnostic:realtime-start-websocket" or
            "diagnostic:realtime-start-handshake" or "diagnostic:realtime-start-other" or
            "diagnostic:realtime-subscribe" or "diagnostic:chromium-ws-created" or
            "diagnostic:chromium-ws-certificate-error" or "diagnostic:chromium-ws-transport-error" or
            "diagnostic:chromium-ws-other-error" or "diagnostic:chromium-ws-intercepted-error" or
            "diagnostic:chromium-ws-protocol-error" or "diagnostic:chromium-ws-csp-error" or
            "diagnostic:chromium-http-interception-ended" or "diagnostic:facade-socket-error-observed")
            return true;

        foreach (var prefix in new[] { "diagnostic:start-http-", "diagnostic:callback-http-",
                     "diagnostic:login-http-", "diagnostic:grant-http-",
                     "diagnostic:realtime-page-http-", "diagnostic:signalr-script-http-", "diagnostic:negotiate-http-",
                     "diagnostic:chromium-ws-http-", "diagnostic:chromium-ws-error-http-",
                     "diagnostic:facade-status-http-", "diagnostic:facade-tenant-http-" })
        {
            if (value.StartsWith(prefix, StringComparison.Ordinal) &&
                value.Length == prefix.Length + 3 &&
                int.TryParse(value.AsSpan(prefix.Length), out var status) &&
                status is >= 100 and <= 599)
                return true;
        }

        return false;
    }

    private sealed record BrowserFixture(string WebRoot, string Control, string? RealtimeMode = null, string? SignalrScript = null);
    private sealed record BrowserGrant(string Nonce, string Challenge);
}
