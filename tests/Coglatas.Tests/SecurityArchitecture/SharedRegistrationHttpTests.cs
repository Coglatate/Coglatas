using System.Net;
using System.Text.Json;
using Coglatas.Application.Tenancy;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Tests.SecurityArchitecture;

[Trait("Category", "PostgreSQLIntegration")]
public sealed class SharedRegistrationHttpTests
{
    private const string PreviewPath = "/api/auth/preview-shared-link";
    private const string JoinPath = "/api/auth/join-by-shared-link";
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

            using var issued = await owner.PostAsJsonAsync(path, new { registrationLimit = 2, validForDays = 7, enableOwnSurveyAuthoring = true });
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
            Assert.True(link.GetProperty("enableOwnSurveyAuthoring").GetBoolean());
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

            using var previewCsrfDenied = await noCsrf.PostAsJsonAsync(PreviewPath, new { token });
            Assert.Equal(HttpStatusCode.Forbidden, previewCsrfDenied.StatusCode);

            using var foreign = await CreateAnonymousAsync(app.Address, SecurityCiFixtureSeed.TenantBSlug);
            using var foreignPreview = await foreign.PostAsJsonAsync(PreviewPath, new { token });
            Assert.Equal(HttpStatusCode.NotFound, foreignPreview.StatusCode);
            using var foreignDenied = await foreign.PostAsJsonAsync(RegisterPath, Payload(token, "shared-foreign@example.invalid"));
            Assert.Equal(HttpStatusCode.NotFound, foreignDenied.StatusCode);
            var tenantId = await db.Workspaces.Where(row => row.Id == workspaceId).Select(row => row.TenantId).SingleAsync();
            using var overrideDenied = await foreign.PostAsJsonAsync(RegisterPath, new
                { token, tenantId, displayName = "Synthetic", email = "shared-override@example.invalid", password = Password });
            Assert.Equal(HttpStatusCode.NotFound, overrideDenied.StatusCode);

            using var first = await CreateAnonymousAsync(app.Address, SecurityCiFixtureSeed.TenantASlug);
            using var second = await CreateAnonymousAsync(app.Address, SecurityCiFixtureSeed.TenantASlug);
            using var third = await CreateAnonymousAsync(app.Address, SecurityCiFixtureSeed.TenantASlug);
            using var anonymousJoin = await first.PostAsJsonAsync(JoinPath, new { token });
            Assert.Equal(HttpStatusCode.Unauthorized, anonymousJoin.StatusCode);
            using var preview = await first.PostAsJsonAsync(PreviewPath, new { token });
            Assert.Equal(HttpStatusCode.OK, preview.StatusCode);
            Assert.True(preview.Headers.CacheControl?.NoStore == true);
            var previewText = await preview.Content.ReadAsStringAsync();
            Assert.DoesNotContain(token, previewText, StringComparison.Ordinal);
            using var previewBody = JsonDocument.Parse(previewText);
            var previewData = previewBody.RootElement.GetProperty("data");
            Assert.Equal(workspaceId, previewData.GetProperty("workspaceId").GetGuid());
            Assert.True(previewData.GetProperty("enableOwnSurveyAuthoring").GetBoolean());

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
            Assert.True(row.GetProperty("enableOwnSurveyAuthoring").GetBoolean());
            var currentVersion = row.GetProperty("versionNo").GetInt64();

            using var stale = await owner.PatchAsJsonAsync($"{path}/{linkId}", new
                { expectedVersionNo = version, registrationLimit = 3, validForDays = 10 });
            Assert.Equal(HttpStatusCode.NotFound, stale.StatusCode);
            using var edited = await owner.PatchAsJsonAsync($"{path}/{linkId}", new
                { expectedVersionNo = currentVersion, registrationLimit = 3, validForDays = 10 });
            Assert.Equal(HttpStatusCode.OK, edited.StatusCode);
            using var editBody = JsonDocument.Parse(await edited.Content.ReadAsStringAsync());
            Assert.True(editBody.RootElement.GetProperty("data").GetProperty("enableOwnSurveyAuthoring").GetBoolean());
            var editedVersion = editBody.RootElement.GetProperty("data").GetProperty("versionNo").GetInt64();
            using var revoked = await owner.PostAsJsonAsync($"{path}/{linkId}/revoke",
                new { expectedVersionNo = editedVersion });
            Assert.Equal(HttpStatusCode.OK, revoked.StatusCode);
            using var revokedPreview = await third.PostAsJsonAsync(PreviewPath, new { token });
            Assert.Equal(HttpStatusCode.NotFound, revokedPreview.StatusCode);
            using var revokedDenied = await third.PostAsJsonAsync(RegisterPath, Payload(token, "shared-third@example.invalid"));
            Assert.Equal(HttpStatusCode.NotFound, revokedDenied.StatusCode);

            var persisted = await db.SharedRegistrationLinks.AsNoTracking().SingleAsync(item => item.Id == linkId);
            Assert.Equal(2, persisted.RegistrationCount);
            Assert.Equal(3, persisted.RegistrationLimit);
            Assert.NotNull(persisted.RevokedAtUtc);
            Assert.NotEqual(token, persisted.TokenHash);
            Assert.Equal(2, await db.Users.CountAsync(item => item.NormalizedEmail.StartsWith("SHARED-")));
            Assert.True(persisted.EnableOwnSurveyAuthoring);
            var firstId = firstBody.RootElement.GetProperty("userId").GetGuid();
            var secondId = secondBody.RootElement.GetProperty("userId").GetGuid();
            var grants = await db.Set<CapabilityGrant>().AsNoTracking()
                .Where(grant => grant.SubjectUserId == firstId || grant.SubjectUserId == secondId).ToListAsync();
            Assert.Equal(2, grants.Count);
            Assert.All(grants, grant =>
            {
                Assert.Equal(CapabilityKeys.SurveyOwnAuthor, grant.CapabilityKey);
                Assert.Equal(CapabilityScopeType.Workspace, grant.ScopeType);
                Assert.Equal(workspaceId, grant.ScopeId);
                Assert.Equal(tenantId, grant.TenantId);
                Assert.Equal(persisted.IssuedByUserId, grant.GrantedByUserId);
            });
            Assert.Contains(grants, grant => grant.SubjectUserId == firstId);
            Assert.Contains(grants, grant => grant.SubjectUserId == secondId);
            var memberships = await db.WorkspaceMembers.AsNoTracking()
                .Where(membership => membership.WorkspaceId == workspaceId &&
                    (membership.UserId == firstId || membership.UserId == secondId)).ToListAsync();
            Assert.Equal(2, memberships.Count);
            Assert.All(memberships, membership => Assert.Equal(WorkspaceRole.Member, membership.Role));
        });
    }

    [PostgreSqlFact]
    public async Task FreshSessionTenantBrowserRegistersWithScopedHintAndReceivesCookiesOnlyOnSuccess()
    {
        await PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
        {
            await using var app = await SecurityArchitectureSignalRFixture.StartAsync(database, sessionTenantResolution: true);
            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var workspace = await db.Workspaces.AsNoTracking().SingleAsync(row => row.Slug == SecurityCiFixtureSeed.TenantAWorkspaceSlug);
            var foreignTenantId = await db.Tenants.Where(row => row.Slug == SecurityCiFixtureSeed.TenantBSlug)
                .Select(row => row.Id).SingleAsync();
            var path = $"/api/workspaces/{workspace.Id}/registration-links";
            using var owner = await app.LoginAsync("owner", SecurityCiFixtureSeed.TenantASlug,
                SecurityCiFixtureSeed.TenantAOwnerEmail);
            using var issue = await owner.PostAsJsonAsync(path, new { registrationLimit = 2, validForDays = 7 });
            Assert.Equal(HttpStatusCode.Created, issue.StatusCode);
            using var body = JsonDocument.Parse(await issue.Content.ReadAsStringAsync());
            var data = body.RootElement.GetProperty("data");
            var token = data.GetProperty("token").GetString()!;
            var linkId = data.GetProperty("link").GetProperty("linkId").GetGuid();
            Assert.Equal(workspace.TenantId, data.GetProperty("tenantId").GetGuid());
            Assert.Equal("#shared=" + token + "&tenant=" + workspace.TenantId.ToString("D"),
                new Uri(data.GetProperty("share").GetProperty("url").GetString()!).Fragment);

            using var guest = await CreateAnonymousAsync(app.Address, null);
            using var missingHint = await guest.PostAsJsonAsync(RegisterPath, Payload(token, "shared-no-tenant@example.invalid"));
            Assert.Equal(HttpStatusCode.NotFound, missingHint.StatusCode);

            using var wrongHint = await guest.PostAsJsonAsync(RegisterPath, new
                { token, tenantId = foreignTenantId, displayName = "Synthetic", email = "shared-wrong-tenant@example.invalid", password = Password });
            Assert.Equal(HttpStatusCode.NotFound, wrongHint.StatusCode);
            Assert.False(wrongHint.Headers.TryGetValues("Set-Cookie", out _));
            using var meBefore = await guest.GetAsync("/api/auth/me");
            Assert.Equal(HttpStatusCode.Unauthorized, meBefore.StatusCode);

            using var accepted = await guest.PostAsJsonAsync(RegisterPath, new
                { token, tenantId = workspace.TenantId, displayName = "Synthetic", email = "shared-fresh@example.invalid", password = Password });
            Assert.Equal(HttpStatusCode.OK, accepted.StatusCode);
            Assert.True(accepted.Headers.TryGetValues("Set-Cookie", out var cookies));
            var issuedCookies = cookies.ToArray();
            Assert.Contains(issuedCookies, cookie => cookie.StartsWith("coglatas_tenant=", StringComparison.Ordinal));
            Assert.Contains(issuedCookies, cookie => cookie.StartsWith(".Coglatas.Auth=", StringComparison.Ordinal));
            using var current = await guest.GetAsync("/api/tenants/current");
            Assert.Equal(HttpStatusCode.OK, current.StatusCode);
            using var tenantBody = JsonDocument.Parse(await current.Content.ReadAsStringAsync());
            Assert.Equal(workspace.TenantId, tenantBody.RootElement.GetProperty("tenantId").GetGuid());
            using var me = await guest.GetAsync("/api/auth/me");
            Assert.Equal(HttpStatusCode.OK, me.StatusCode);
            using var meBody = JsonDocument.Parse(await me.Content.ReadAsStringAsync());
            Assert.Contains(meBody.RootElement.GetProperty("workspaces").EnumerateArray(),
                row => row.GetProperty("id").GetGuid() == workspace.Id);

            using var authenticatedOther = await app.LoginAsync("beta", SecurityCiFixtureSeed.TenantBSlug,
                SecurityCiFixtureSeed.TenantBOwnerEmail);
            using var existingActor = await authenticatedOther.PostAsJsonAsync(RegisterPath, new
                { token, tenantId = workspace.TenantId, displayName = "Synthetic", email = "shared-authenticated@example.invalid", password = Password });
            Assert.Equal(HttpStatusCode.NotFound, existingActor.StatusCode);
            using var stillBeta = await authenticatedOther.GetAsync("/api/tenants/current");
            Assert.Equal(HttpStatusCode.OK, stillBeta.StatusCode);
            using var betaBody = JsonDocument.Parse(await stillBeta.Content.ReadAsStringAsync());
            Assert.Equal(foreignTenantId, betaBody.RootElement.GetProperty("tenantId").GetGuid());

            var persisted = await db.SharedRegistrationLinks.AsNoTracking().SingleAsync(row => row.Id == linkId);
            Assert.Equal(1, persisted.RegistrationCount);
            Assert.Equal(1, await db.Users.CountAsync(row => row.NormalizedEmail.StartsWith("SHARED-")));
        });
    }

    [PostgreSqlFact]
    public async Task SharedSchoolNatAdmitsTwentyFourDistinctConcurrentAccountsWithinLinkCapacity()
    {
        await PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
        {
            const int capacity = 24;
            await using var app = await SecurityArchitectureSignalRFixture.StartAsync(database, enableRateLimiting: true);
            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var workspace = await db.Workspaces.AsNoTracking()
                .SingleAsync(row => row.Slug == SecurityCiFixtureSeed.TenantAWorkspaceSlug);
            var path = $"/api/workspaces/{workspace.Id}/registration-links";
            using var owner = await app.LoginAsync("owner", SecurityCiFixtureSeed.TenantASlug,
                SecurityCiFixtureSeed.TenantAOwnerEmail);
            using var issue = await owner.PostAsJsonAsync(path, new { registrationLimit = capacity, validForDays = 7 });
            Assert.Equal(HttpStatusCode.Created, issue.StatusCode);
            using var body = JsonDocument.Parse(await issue.Content.ReadAsStringAsync());
            var data = body.RootElement.GetProperty("data");
            var token = data.GetProperty("token").GetString()!;
            var linkId = data.GetProperty("link").GetProperty("linkId").GetGuid();

            // Separate CSRF/auth cookie jars, one actual loopback source address.
            // No spoofed IP headers, limiter bypass, retries or mocked storage.
            var address = app.Address;
            var workspaceId = workspace.Id;
            var users = await Task.WhenAll(Enumerable.Range(0, capacity).Select(async index =>
            {
                using var guest = await CreateAnonymousAsync(address, SecurityCiFixtureSeed.TenantASlug);
                var email = $"shared-nat-{index:D2}@example.invalid";
                using var response = await guest.PostAsJsonAsync(RegisterPath, Payload(token, email));
                Assert.Equal(HttpStatusCode.OK, response.StatusCode);
                using var me = await guest.GetAsync("/api/auth/me");
                Assert.Equal(HttpStatusCode.OK, me.StatusCode);
                using var current = JsonDocument.Parse(await me.Content.ReadAsStringAsync());
                Assert.Equal(email, current.RootElement.GetProperty("email").GetString());
                Assert.Contains(current.RootElement.GetProperty("workspaces").EnumerateArray(),
                    row => row.GetProperty("id").GetGuid() == workspaceId);
                return current.RootElement.GetProperty("userId").GetGuid();
            }));
            Assert.Equal(capacity, users.Distinct().Count());

            using var overflow = await CreateAnonymousAsync(app.Address, SecurityCiFixtureSeed.TenantASlug);
            using var denied = await overflow.PostAsJsonAsync(RegisterPath, Payload(token, "shared-nat-overflow@example.invalid"));
            Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
            using var stillAnonymous = await overflow.GetAsync("/api/auth/me");
            Assert.Equal(HttpStatusCode.Unauthorized, stillAnonymous.StatusCode);
            var persisted = await db.SharedRegistrationLinks.AsNoTracking().SingleAsync(row => row.Id == linkId);
            Assert.Equal(capacity, persisted.RegistrationCount);
            Assert.Equal(capacity, await db.Users.CountAsync(row => row.NormalizedEmail.StartsWith("SHARED-NAT-")));
            Assert.Equal(capacity, await db.WorkspaceMembers.CountAsync(row =>
                row.WorkspaceId == workspace.Id && users.Contains(row.UserId)));
        });
    }

    private static object Payload(string token, string email) =>
        new { token, displayName = "Synthetic participant", email, password = Password };

    private static HttpClient CreateClient(Uri address, string? tenant)
    {
        var client = new HttpClient(new HttpClientHandler
        {
            AllowAutoRedirect = false,
            CookieContainer = new CookieContainer()
        }) { BaseAddress = address };
        if (tenant is not null)
            client.DefaultRequestHeaders.Add("X-Tenant-Slug", tenant);
        return client;
    }

    private static async Task<HttpClient> CreateAnonymousAsync(Uri address, string? tenant)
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
