using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Tests.SecurityArchitecture;

[Trait("Category", "PostgreSQLIntegration")]
public sealed class SharedRegistrationHttpTests
{
    private const string RegisterPath = "/api/auth/register-by-shared-link";
    private const string Password = "Synthetic-Registration-Password123";

    [PostgreSqlFact]
    public async Task SharedLinkSupportsTwoSeparateCookieSessionsAndCurrentManagerSettings()
    {
        await PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
        {
            await using var app = await SecurityArchitectureSignalRFixture.StartAsync(database);
            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var workspaceId = await db.Workspaces.Where(row => row.Slug == SecurityCiFixtureSeed.TenantAWorkspaceSlug)
                .Select(row => row.Id).SingleAsync();
            var path = $"/api/workspaces/{workspaceId}/registration-links";

            using var owner = await app.LoginAsync("owner", SecurityCiFixtureSeed.TenantASlug,
                SecurityCiFixtureSeed.TenantAOwnerEmail);
            using var member = await app.LoginAsync("member", SecurityCiFixtureSeed.TenantASlug,
                SecurityCiFixtureSeed.TenantAMemberEmail);
            using var denied = await member.PostAsJsonAsync(path, new { registrationLimit = 2, validForDays = 7 });
            Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);

            using var issued = await owner.PostAsJsonAsync(path, new { registrationLimit = 2, validForDays = 7 });
            Assert.Equal(HttpStatusCode.Created, issued.StatusCode);
            Assert.True(issued.Headers.CacheControl?.NoStore == true);
            using var issuedBody = JsonDocument.Parse(await issued.Content.ReadAsStringAsync());
            var data = issuedBody.RootElement.GetProperty("data");
            var token = data.GetProperty("token").GetString()!;
            var link = data.GetProperty("link");
            var linkId = link.GetProperty("linkId").GetGuid();
            var version = link.GetProperty("versionNo").GetInt64();
            Assert.Equal(workspaceId, link.GetProperty("workspaceId").GetGuid());
            Assert.Equal(0, link.GetProperty("registrationCount").GetInt32());
            Assert.Matches("^[a-f0-9]{64}$", token);
            var share = data.GetProperty("share");
            var shareUrl = share.GetProperty("url").GetString()!;
            Assert.Equal(app.Address.GetLeftPart(UriPartial.Authority) + "/app/register/invite#shared=" + token, shareUrl);
            Assert.True(Convert.FromBase64String(share.GetProperty("pngBase64").GetString()!)
                .SequenceEqual(Coglatas.Web.Models.AqQrDocuments.Png(shareUrl)));

            using var noCsrf = CreateClient(app.Address, SecurityCiFixtureSeed.TenantASlug);
            using var csrfDenied = await noCsrf.PostAsJsonAsync(RegisterPath,
                Payload(token, "shared-csrf@example.invalid"));
            Assert.Equal(HttpStatusCode.Forbidden, csrfDenied.StatusCode);

            using var foreign = await CreateAnonymousAsync(app.Address, SecurityCiFixtureSeed.TenantBSlug);
            using var foreignDenied = await foreign.PostAsJsonAsync(RegisterPath, Payload(token, "shared-foreign@example.invalid"));
            Assert.Equal(HttpStatusCode.NotFound, foreignDenied.StatusCode);

            using var first = await CreateAnonymousAsync(app.Address, SecurityCiFixtureSeed.TenantASlug);
            using var second = await CreateAnonymousAsync(app.Address, SecurityCiFixtureSeed.TenantASlug);
            using var third = await CreateAnonymousAsync(app.Address, SecurityCiFixtureSeed.TenantASlug);
            using var firstResponse = await first.PostAsJsonAsync(RegisterPath, Payload(token, "shared-first@example.invalid"));
            Assert.Equal(HttpStatusCode.OK, firstResponse.StatusCode);
            Assert.True(firstResponse.Headers.CacheControl?.NoStore == true);
            using var duplicate = await third.PostAsJsonAsync(RegisterPath, Payload(token, "SHARED-FIRST@example.invalid"));
            Assert.Equal(HttpStatusCode.NotFound, duplicate.StatusCode);
            using var secondResponse = await second.PostAsJsonAsync(RegisterPath, Payload(token, "shared-second@example.invalid"));
            Assert.Equal(HttpStatusCode.OK, secondResponse.StatusCode);

            using var firstMe = await first.GetAsync("/api/auth/me");
            using var secondMe = await second.GetAsync("/api/auth/me");
            Assert.Equal(HttpStatusCode.OK, firstMe.StatusCode);
            Assert.Equal(HttpStatusCode.OK, secondMe.StatusCode);
            using var firstBody = JsonDocument.Parse(await firstResponse.Content.ReadAsStringAsync());
            using var secondBody = JsonDocument.Parse(await secondResponse.Content.ReadAsStringAsync());
            Assert.NotEqual(firstBody.RootElement.GetProperty("userId").GetGuid(),
                secondBody.RootElement.GetProperty("userId").GetGuid());

            using var full = await third.PostAsJsonAsync(RegisterPath, Payload(token, "shared-third@example.invalid"));
            Assert.Equal(HttpStatusCode.NotFound, full.StatusCode);

            using var listing = await owner.GetAsync(path);
            Assert.Equal(HttpStatusCode.OK, listing.StatusCode);
            var listText = await listing.Content.ReadAsStringAsync();
            Assert.DoesNotContain(token, listText, StringComparison.Ordinal);
            Assert.DoesNotContain("tokenHash", listText, StringComparison.OrdinalIgnoreCase);
            using var listBody = JsonDocument.Parse(listText);
            var row = Assert.Single(listBody.RootElement.GetProperty("data").GetProperty("items").EnumerateArray());
            Assert.Equal(linkId, row.GetProperty("linkId").GetGuid());
            Assert.Equal(2, row.GetProperty("registrationCount").GetInt32());
            var currentVersion = row.GetProperty("versionNo").GetInt64();

            using var stale = await owner.PatchAsJsonAsync($"{path}/{linkId}", new
                { expectedVersionNo = version, registrationLimit = 3, validForDays = 10 });
            Assert.Equal(HttpStatusCode.NotFound, stale.StatusCode);
            using var edited = await owner.PatchAsJsonAsync($"{path}/{linkId}", new
                { expectedVersionNo = currentVersion, registrationLimit = 3, validForDays = 10 });
            Assert.Equal(HttpStatusCode.OK, edited.StatusCode);
            using var editBody = JsonDocument.Parse(await edited.Content.ReadAsStringAsync());
            var editedVersion = editBody.RootElement.GetProperty("data").GetProperty("versionNo").GetInt64();
            using var revoked = await owner.PostAsJsonAsync($"{path}/{linkId}/revoke",
                new { expectedVersionNo = editedVersion });
            Assert.Equal(HttpStatusCode.OK, revoked.StatusCode);
            using var revokedDenied = await third.PostAsJsonAsync(RegisterPath, Payload(token, "shared-third@example.invalid"));
            Assert.Equal(HttpStatusCode.NotFound, revokedDenied.StatusCode);

            var persisted = await db.SharedRegistrationLinks.AsNoTracking().SingleAsync(item => item.Id == linkId);
            Assert.Equal(2, persisted.RegistrationCount);
            Assert.Equal(3, persisted.RegistrationLimit);
            Assert.NotNull(persisted.RevokedAtUtc);
            Assert.NotEqual(token, persisted.TokenHash);
            Assert.Equal(2, await db.Users.CountAsync(item => item.NormalizedEmail.StartsWith("SHARED-")));
        });
    }

    private static object Payload(string token, string email) =>
        new { token, displayName = "Synthetic participant", email, password = Password };

    private static HttpClient CreateClient(Uri address, string tenant)
    {
        var client = new HttpClient(new HttpClientHandler
        {
            AllowAutoRedirect = false,
            CookieContainer = new CookieContainer()
        }) { BaseAddress = address };
        client.DefaultRequestHeaders.Add("X-Tenant-Slug", tenant);
        return client;
    }

    private static async Task<HttpClient> CreateAnonymousAsync(Uri address, string tenant)
    {
        var client = CreateClient(address, tenant);
        try
        {
            using var csrf = await client.GetAsync("/api/security/csrf-token");
            csrf.EnsureSuccessStatusCode();
            using var body = JsonDocument.Parse(await csrf.Content.ReadAsStringAsync());
            client.DefaultRequestHeaders.Add(body.RootElement.GetProperty("headerName").GetString()!,
                body.RootElement.GetProperty("token").GetString()!);
            return client;
        }
        catch
        {
            client.Dispose();
            throw;
        }
    }
}
