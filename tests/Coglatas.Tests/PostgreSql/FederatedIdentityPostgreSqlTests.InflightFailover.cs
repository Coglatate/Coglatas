using System.Net;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Tests.PostgreSql;

public sealed partial class FederatedIdentityPostgreSqlTests
{
    [PostgreSqlFact]
    public Task SharedKeyRingCompletesInFlightChallengeAfterHostRestart() =>
        VerifyInflightFailoverAsync(rotateRevision: false);

    [PostgreSqlFact]
    public Task SharedKeyRingRejectsInFlightChallengeAfterRevisionRotation() =>
        VerifyInflightFailoverAsync(rotateRevision: true);

    private static Task VerifyInflightFailoverAsync(bool rotateRevision) =>
        WithDatabase(async database =>
        {
            var graph = await SeedAsync(database, now: DateTimeOffset.UtcNow);
            var keyRing = Directory.CreateTempSubdirectory("coglatas-oidc-inflight-fixture-");
            using var provider = new SyntheticGoogleProvider();
            try
            {
                var validCookies = new CookieContainer();
                var unrelatedCookies = new CookieContainer();
                HostChallenge pending;
                HostChallenge unrelated;
                await using (var issuer = await OidcTestHost.CreateAsync(database, graph,
                    fixtureKeyRing: keyRing, sharedProvider: provider))
                {
                    using var browser = issuer.CreateBrowser(validCookies);
                    pending = await StartChallengeAsync(browser, provider, Token);
                    using var other = issuer.CreateBrowser(unrelatedCookies);
                    unrelated = await StartChallengeAsync(other, provider, Token);
                    Assert.NotEmpty(keyRing.EnumerateFiles("key-*.xml"));
                    Assert.Equal(0, provider.ExchangeCount);
                }

                // The issuing app is disposed while the independently owned
                // synthetic provider still holds the outstanding code grants.
                // Unrelated state protection must fail before token exchange.
                await using (var foreignHost = await OidcTestHost.CreateAsync(database, graph,
                    sharedProvider: provider))
                {
                    using var foreign = foreignHost.CreateBrowser(unrelatedCookies);
                    using var denied = await foreign.GetAsync(unrelated.Callback);
                    Assert.Equal(HttpStatusCode.Redirect, denied.StatusCode);
                    Assert.Equal(HostFailurePath, denied.Headers.Location?.OriginalString);
                    Assert.Equal(0, provider.ExchangeCount);
                    using var anonymous = await foreign.GetAsync("/api/auth/host-test");
                    Assert.Equal(HttpStatusCode.Unauthorized, anonymous.StatusCode);
                }
                await AssertInflightUncommittedAsync(database, graph);

                var expectedRevision = graph.Revision;
                if (rotateRevision)
                {
                    await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                        UPDATE federated_identity_connections SET "Enabled"=false WHERE "Id"=@id;
                        UPDATE federated_identity_connections SET "Enabled"=true WHERE "Id"=@id;
                        """, ("id", graph.ConnectionId));
                    expectedRevision = await ReadRevisionAsync(database, graph.ConnectionId);
                    Assert.NotEqual(Guid.Empty, expectedRevision);
                    Assert.NotEqual(graph.Revision, expectedRevision);
                }

                await using var replacement = await OidcTestHost.CreateAsync(database, graph,
                    fixtureKeyRing: keyRing, sharedProvider: provider);
                using var resumed = replacement.CreateBrowser(validCookies);
                // Exercise the original callback and the real framework state,
                // correlation, nonce and PKCE protections without altering them.
                using (var callback = await resumed.GetAsync(pending.Callback))
                {
                    Assert.Equal(HttpStatusCode.Redirect, callback.StatusCode);
                    Assert.Equal(rotateRevision ? HostFailurePath : HostSuccessPath,
                        callback.Headers.Location?.OriginalString);
                    if (!rotateRevision)
                        replacement.AssertBoundedCookie(callback);
                }

                Assert.Equal(1, provider.ExchangeCount);
                Guid userId;
                if (rotateRevision)
                {
                    using var rejected = await resumed.GetAsync("/api/auth/host-test");
                    Assert.Equal(HttpStatusCode.Unauthorized, rejected.StatusCode);
                    await AssertInflightUncommittedAsync(database, graph);
                    using var fresh = replacement.CreateBrowser();
                    userId = await ReadCanonicalUserAfterChallengeAsync(replacement, fresh);
                    Assert.Equal(2, provider.ExchangeCount);
                }
                else
                {
                    userId = await ReadCanonicalUserAsync(resumed);
                    using var replay = await resumed.GetAsync(pending.Callback);
                    Assert.Equal(HttpStatusCode.Redirect, replay.StatusCode);
                    Assert.Equal(HostFailurePath, replay.Headers.Location?.OriginalString);
                    Assert.Equal(1, provider.ExchangeCount);
                }
                Assert.Equal(expectedRevision, await ReadRevisionAsync(database, graph.ConnectionId));
                await AssertCommittedAsync(database, graph with { Revision = expectedRevision }, userId);
            }
            finally
            {
                keyRing.Delete(recursive: true);
            }
        });

    private static async Task<Guid> ReadCanonicalUserAfterChallengeAsync(
        OidcTestHost host, HttpClient browser)
    {
        var challenge = await StartChallengeAsync(browser, host.Provider, Token);
        using var callback = await browser.GetAsync(challenge.Callback);
        Assert.Equal(HttpStatusCode.Redirect, callback.StatusCode);
        Assert.Equal(HostSuccessPath, callback.Headers.Location?.OriginalString);
        host.AssertBoundedCookie(callback);
        return await ReadCanonicalUserAsync(browser);
    }

    private static async Task AssertInflightUncommittedAsync(string database, Graph graph)
    {
        await using var verify = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
        Assert.False(await verify.Users.AnyAsync(user => user.NormalizedEmail == InviteEmail.ToUpperInvariant()));
        Assert.False(await verify.Sessions.AnyAsync());
        Assert.Equal(0L, await CountLinksAsync(database));
        Assert.Null((await verify.Invites.SingleAsync(invite => invite.Id == graph.Invite.Id)).AcceptedAt);
    }
}
