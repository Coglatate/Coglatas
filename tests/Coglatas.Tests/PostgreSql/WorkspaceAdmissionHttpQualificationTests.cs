using System.Net;
using System.Reflection;
using System.Security.Claims;
using System.Text.Json;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.MembershipAdmission;
using Coglatas.Domain.MembershipAdmission;
using Coglatas.Infrastructure.MembershipAdmission;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Infrastructure.Security;
using Coglatas.Web.Configuration;
using Coglatas.Web.Controllers;
using Coglatas.Web.Middleware;
using Coglatas.Web.Models;
using Coglatas.Web.Services;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc.ApplicationParts;
using Microsoft.AspNetCore.Mvc.Controllers;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace Coglatas.Tests.PostgreSql;

public sealed partial class WorkspaceAdmissionMembershipStagingPostgreSqlTests
{
    [PostgreSqlFact]
    public Task AdmissionIssuanceProjectionPreservesShareFieldsWithoutLoggingTheCredential() =>
        WithIntegratedAsync(async fixture =>
        {
            var issued = await fixture.ManagerCommands.IssueAsync(fixture.Graph.WorkspaceId, 2, 7);
            Assert.NotNull(issued);
            var share = WorkspaceAdmissionShareArtifact.Create(new Uri("https://portal.example.test/"), issued.Token);
            var response = new WorkspaceAdmissionIssuedShareResponse(issued, share);

            Assert.Equal(issued.LinkId, response.LinkId);
            Assert.Equal(fixture.Graph.WorkspaceId, response.WorkspaceId);
            Assert.Equal(2, response.RequestLimit);
            Assert.Equal(Now.AddDays(7), response.ExpiresAtUtc);
            Assert.Equal(1L, response.VersionNo);
            Assert.True(share.Url.AsSpan().SequenceEqual(response.Url));
            Assert.True(share.PngBase64.AsSpan().SequenceEqual(response.PngBase64));
            Assert.Equal(nameof(WorkspaceAdmissionIssuedShareResponse), response.ToString());
        });

    [PostgreSqlFact]
    public Task AdmissionHttpCandidateIsExcludedFromNormalDiscovery() =>
        WithIntegratedAsync(async fixture =>
        {
            await using var host = await AdmissionHttpHost.StartAsync(fixture, includeCandidate: false);
            var feature = new ControllerFeature();
            host.App.Services.GetRequiredService<ApplicationPartManager>().PopulateFeature(feature);
            Assert.DoesNotContain(typeof(WorkspaceAdmissionReviewController).GetTypeInfo(), feature.Controllers);
            using var manager = host.CreateClient();
            await LoginAdmissionActorAsync(manager, fixture.Graph.ManagerId, fixture.Graph.SessionId);
            using var response = await manager.GetAsync(host.Path + "/links");
            Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
            await using var observer = fixture.Factory.CreateDbContext();
            Assert.Empty(await observer.Set<WorkspaceAdmissionLink>().ToListAsync());
        });

    [PostgreSqlFact]
    public Task AdmissionHttpIssuesAndApprovesThroughActualPostgreSqlWithCookieAndCsrf() =>
        WithIntegratedAsync(async fixture =>
        {
            await using var host = await AdmissionHttpHost.StartAsync(fixture);
            using var manager = host.CreateClient();
            using var applicant = host.CreateClient();
            var applicantActor = fixture.ApplicantActor(0);
            await LoginAdmissionActorAsync(manager, fixture.Graph.ManagerId, fixture.Graph.SessionId);
            await LoginAdmissionActorAsync(applicant, applicantActor.ActorId, applicantActor.ActorSessionId);

            using (var noCsrf = await manager.PostAsJsonAsync(host.Path + "/links", new { requestLimit = 2, validForDays = 7 }))
                Assert.Equal(HttpStatusCode.Forbidden, noCsrf.StatusCode);
            await using (var observer = fixture.Factory.CreateDbContext())
                Assert.Empty(await observer.Set<WorkspaceAdmissionLink>().ToListAsync());

            using var issuedResponse = await PostAdmissionAsync(manager, host.Path + "/links",
                new { requestLimit = 2, validForDays = 7 });
            Assert.Equal(HttpStatusCode.Created, issuedResponse.StatusCode);
            var issued = await ReadAdmissionDataAsync(issuedResponse);
            Assert.Equal(fixture.Graph.WorkspaceId, issued.GetProperty("workspaceId").GetGuid());
            Assert.Equal(2, issued.GetProperty("requestLimit").GetInt32());
            Assert.Equal(1L, issued.GetProperty("versionNo").GetInt64());
            var linkId = issued.GetProperty("linkId").GetGuid();
            var url = new Uri(issued.GetProperty("url").GetString()!);
            Assert.Equal("https://portal.example.test", url.GetLeftPart(UriPartial.Authority));
            Assert.Equal("/app/join/workspace", url.AbsolutePath);
            Assert.Empty(url.Query);
            Assert.StartsWith("#token=", url.Fragment, StringComparison.Ordinal);
            var token = url.Fragment[7..];
            Assert.True(WorkspaceAdmissionCredentials.IsCanonicalToken(token));
            Assert.StartsWith("iVBORw0KGgo", issued.GetProperty("pngBase64").GetString()!, StringComparison.Ordinal);
            Assert.False(issued.TryGetProperty("token", out _));

            using (var denied = await applicant.GetAsync(host.Path + "/links"))
                Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
            using (var eligibleResponse = await PostAdmissionAsync(applicant, "/api/admission/own", new { token }))
            {
                var eligible = await ReadAdmissionDataAsync(eligibleResponse);
                Assert.Equal("eligible", eligible.GetProperty("status").GetString());
                Assert.Equal(JsonValueKind.Null, eligible.GetProperty("requestId").ValueKind);
            }

            using var submittedResponse = await PostAdmissionAsync(applicant, "/api/admission/submit", new { token });
            var submitted = await ReadAdmissionDataAsync(submittedResponse);
            Assert.Equal("Pending", submitted.GetProperty("status").GetString());
            var requestId = submitted.GetProperty("requestId").GetGuid();
            using (var duplicate = await PostAdmissionAsync(applicant, "/api/admission/submit", new { token }))
                Assert.Equal(HttpStatusCode.NotFound, duplicate.StatusCode);

            using var requestsResponse = await manager.GetAsync(host.Path + "/requests?take=1");
            var page = await ReadAdmissionDataAsync(requestsResponse);
            var row = Assert.Single(page.GetProperty("items").EnumerateArray());
            Assert.Equal(requestId, row.GetProperty("requestId").GetGuid());
            Assert.Equal(linkId, row.GetProperty("linkId").GetGuid());
            Assert.Equal("Pending", row.GetProperty("status").GetString());
            Assert.True(row.GetProperty("reviewAllowed").GetBoolean());
            var selection = new WorkspaceAdmissionReviewSelection(linkId, requestId,
                ExpectedRequestVersionNo: row.GetProperty("requestVersion").GetInt64(),
                ExpectedLinkVersionNo: row.GetProperty("linkVersion").GetInt64());
            Assert.False(page.GetRawText().Contains(token, StringComparison.Ordinal));
            Assert.False(page.GetRawText().Contains("@example.invalid", StringComparison.Ordinal));

            // An omitted decision must not become an implicit rejection.
            using (var invalid = await PostAdmissionAsync(manager, host.Path + "/requests/review",
                new { items = new[] { selection } }))
                Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);

            using (var reviewedResponse = await PostAdmissionAsync(manager, host.Path + "/requests/review",
                new { approve = true, items = new[] { selection } }))
                Assert.True((await ReadAdmissionDataAsync(reviewedResponse)).GetProperty("reviewed").GetBoolean());

            using (var approvedResponse = await PostAdmissionAsync(applicant, "/api/admission/own", new { token }))
                Assert.Equal("approved", (await ReadAdmissionDataAsync(approvedResponse)).GetProperty("status").GetString());

            using (var linksResponse = await manager.GetAsync(host.Path + "/links"))
            {
                var links = await ReadAdmissionDataAsync(linksResponse);
                Assert.False(links.GetRawText().Contains(token, StringComparison.Ordinal));
                Assert.False(links.GetRawText().Contains("tokenHash", StringComparison.OrdinalIgnoreCase));
                Assert.False(links.GetRawText().Contains("pngBase64", StringComparison.Ordinal));
            }
            using (var revokedResponse = await PostAdmissionAsync(manager, host.Path + "/links/" + linkId + "/revoke",
                new { expectedLinkVersionNo = 2 }))
                Assert.True((await ReadAdmissionDataAsync(revokedResponse)).GetProperty("revoked").GetBoolean());

            await using var db = fixture.Factory.CreateDbContext();
            var request = await db.Set<WorkspaceAdmissionRequest>().SingleAsync();
            Assert.Equal(WorkspaceAdmissionRequestStatus.Approved, request.Status);
            Assert.Equal(2L, request.VersionNo);
            Assert.Equal(2, await db.WorkspaceMembers.CountAsync());
            Assert.Equal(1, await db.ConversationMembers.CountAsync());
            Assert.Equal(2, await db.OutboxEvents.CountAsync());
            Assert.Equal(2, await db.AuditLogs.CountAsync());
            Assert.NotNull((await db.Set<WorkspaceAdmissionLink>().SingleAsync()).RevokedAtUtc);
        });

    [PostgreSqlFact]
    public Task AdmissionApiAntiforgeryStillRejectsMissingTokenWithoutGlobalMiddleware() =>
        WithIntegratedAsync(async fixture =>
        {
            // Exercise the endpoint-owned filter on the API-only MVC host,
            // without relying on the separate global CSRF middleware.
            await using var host = await AdmissionHttpHost.StartAsync(fixture, enableGlobalCsrf: false);
            using var manager = host.CreateClient();
            await LoginAdmissionActorAsync(manager, fixture.Graph.ManagerId, fixture.Graph.SessionId);
            using (var missing = await manager.PostAsJsonAsync(host.Path + "/links",
                new { requestLimit = 2, validForDays = 7 }))
            {
                Assert.Equal(HttpStatusCode.Forbidden, missing.StatusCode);
                using var error = JsonDocument.Parse(await missing.Content.ReadAsStringAsync());
                Assert.Equal("CsrfRejected", error.RootElement.GetProperty("error").GetProperty("code").GetString());
            }
            await using (var observer = fixture.Factory.CreateDbContext())
                Assert.Empty(await observer.Set<WorkspaceAdmissionLink>().ToListAsync());

            using var accepted = await PostAdmissionAsync(manager, host.Path + "/links",
                new { requestLimit = 2, validForDays = 7 });
            Assert.Equal(HttpStatusCode.Created, accepted.StatusCode);
        });

    [PostgreSqlFact]
    public Task AdmissionHttpRejectsMalformedAndQueryCredentialsAndUsesExistingApplicantRateLimit() =>
        WithIntegratedAsync(async fixture =>
        {
            await using var host = await AdmissionHttpHost.StartAsync(fixture);
            using var anonymous = host.CreateClient();
            using (var challenge = await anonymous.GetAsync(host.Path + "/links"))
                Assert.Equal(HttpStatusCode.Unauthorized, challenge.StatusCode);

            using var applicant = host.CreateClient();
            var actor = fixture.ApplicantActor(0);
            await LoginAdmissionActorAsync(applicant, actor.ActorId, actor.ActorSessionId);
            var csrf = await ReadAdmissionCsrfAsync(applicant);
            var synthetic = new string('a', 64);
            using (var malformed = await PostAdmissionAsync(applicant, "/api/admission/own",
                new { token = synthetic, workspaceId = fixture.Graph.WorkspaceId }, csrf))
            {
                Assert.Equal(HttpStatusCode.BadRequest, malformed.StatusCode);
                Assert.False((await malformed.Content.ReadAsStringAsync()).Contains(synthetic, StringComparison.Ordinal));
            }
            using (var query = await PostAdmissionAsync(applicant, "/api/admission/own?extra=1", new { token = synthetic }, csrf))
                Assert.Equal(HttpStatusCode.NotFound, query.StatusCode);

            // The canonical invite policy allows ten attempts per current actor
            // per minute. Two attempts above consumed slots, including the
            // invalid model-state request, before the Application boundary.
            for (var attempt = 0; attempt < 8; attempt++)
            {
                using var response = await PostAdmissionAsync(applicant, "/api/admission/own", new { token = synthetic }, csrf);
                Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
                Assert.True(response.Headers.CacheControl?.NoStore == true);
                Assert.False((await response.Content.ReadAsStringAsync()).Contains(synthetic, StringComparison.Ordinal));
            }

            using var limited = await PostAdmissionAsync(applicant, "/api/admission/own", new { token = synthetic }, csrf);
            Assert.Equal(HttpStatusCode.TooManyRequests, limited.StatusCode);
            await using var observer = fixture.Factory.CreateDbContext();
            Assert.Empty(await observer.Set<WorkspaceAdmissionLink>().ToListAsync());
            Assert.Empty(await observer.Set<WorkspaceAdmissionRequest>().ToListAsync());
        });

    private static async Task<JsonElement> ReadAdmissionDataAsync(HttpResponseMessage response)
    {
        Assert.True(response.IsSuccessStatusCode);
        Assert.True(response.Headers.CacheControl?.NoStore == true);
        using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        Assert.False(string.IsNullOrWhiteSpace(json.RootElement.GetProperty("requestId").GetString()));
        return json.RootElement.GetProperty("data").Clone();
    }

    private static async Task<string> ReadAdmissionCsrfAsync(HttpClient client)
    {
        using var response = await client.GetAsync("/api/security/csrf-token");
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return json.RootElement.GetProperty("token").GetString()!;
    }

    private static async Task<HttpResponseMessage> PostAdmissionAsync(HttpClient client, string path,
        object body, string? csrf = null)
    {
        csrf ??= await ReadAdmissionCsrfAsync(client);
        using var request = new HttpRequestMessage(HttpMethod.Post, path);
        request.Content = JsonContent.Create(body);
        request.Headers.Add(SecurityOptions.CsrfHeaderName, csrf);
        return await client.SendAsync(request);
    }

    private static async Task LoginAdmissionActorAsync(HttpClient client, Guid userId, Guid sessionId)
    {
        using var response = await PostAdmissionAsync(client, $"/_review/admission-login/{userId}/{sessionId}", new { });
        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
    }

    private sealed class AdmissionControllerFeatureProvider : IApplicationFeatureProvider<ControllerFeature>
    {
        public void PopulateFeature(IEnumerable<ApplicationPart> parts, ControllerFeature feature) =>
            feature.Controllers.Add(typeof(WorkspaceAdmissionReviewController).GetTypeInfo());
    }

    private sealed class AdmissionHttpHost(WebApplication app, Uri address, Guid workspaceId) : IAsyncDisposable
    {
        public WebApplication App { get; } = app;
        public string Path => "/api/workspaces/" + workspaceId + "/admission";

        public HttpClient CreateClient() => new(new HttpClientHandler
        {
            AllowAutoRedirect = false,
            CookieContainer = new CookieContainer()
        }) { BaseAddress = address };

        public static async Task<AdmissionHttpHost> StartAsync(IntegratedFixture fixture, bool includeCandidate = true,
            bool enableGlobalCsrf = true)
        {
            var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = "Test" });
            builder.WebHost.UseKestrel().UseUrls("http://127.0.0.1:0");
            builder.Logging.ClearProviders();
            builder.Services.AddHttpContextAccessor();
            var security = new SecurityOptions { CookieSecurePolicy = CookieSecurePolicy.None };
            builder.Services.Configure<SecurityOptions>(options => options.EnableCsrfProtection = enableGlobalCsrf);
            builder.Services.AddAntiforgery(options => HttpSecurityPolicy.ConfigureAntiforgery(options, security));
            builder.Services.AddAuthentication(CookieAuthenticationDefaults.AuthenticationScheme).AddCookie(options =>
            {
                HttpSecurityPolicy.ConfigureAuthenticationCookie(options, security);
                options.Events.OnRedirectToLogin = context =>
                {
                    context.Response.StatusCode = StatusCodes.Status401Unauthorized;
                    return Task.CompletedTask;
                };
                options.Events.OnRedirectToAccessDenied = context =>
                {
                    context.Response.StatusCode = StatusCodes.Status403Forbidden;
                    return Task.CompletedTask;
                };
            });
            builder.Services.AddAuthorization();
            builder.Services.AddRateLimiter(HttpSecurityPolicy.ConfigureRateLimiting);
            builder.Services.AddScoped<ICurrentUser, CurrentUserService>();
            builder.Services.AddSingleton(fixture.Tenant);
            builder.Services.AddSingleton<IClock>(new FixedClock(Now));
            builder.Services.AddSingleton<ITokenHasher, Sha256TokenHasher>();
            builder.Services.AddSingleton<IDbContextFactory<AppDbContext>>(fixture.Factory);
            builder.Services.AddSingleton<IWorkspaceAdmissionVerifiedIdentitySource>(fixture.Verified);
            builder.Services.AddSingleton(new WorkspaceAdmissionTransportOrigin(new Uri("https://portal.example.test/")));
            builder.Services.AddScoped<WorkspaceAdmissionCredentials>();
            builder.Services.AddScoped<IWorkspaceAdmissionTransactionAuthority<AppDbContext>, AppDbContextWorkspaceAdmissionAuthority>();
            builder.Services.AddScoped<IWorkspaceAdmissionReviewEffects<AppDbContext>, AppDbContextWorkspaceAdmissionReviewEffects>();
            builder.Services.AddScoped<IWorkspaceAdmissionCommandStore, PostgreSqlWorkspaceAdmissionCommands<AppDbContext>>();
            builder.Services.AddScoped<IWorkspaceAdmissionReadStore, AppDbContextWorkspaceAdmissionReadStore>();
            builder.Services.AddScoped<WorkspaceAdmissionCommands>();
            builder.Services.AddScoped<WorkspaceAdmissionQueries>();

            var mvc = builder.Services.AddControllers().AddApplicationPart(typeof(WorkspaceAdmissionReviewController).Assembly);
            if (includeCandidate)
                mvc.ConfigureApplicationPartManager(manager => manager.FeatureProviders.Add(new AdmissionControllerFeatureProvider()));
            var app = builder.Build();
            // Test-only finite diagnostics: never export exception messages,
            // request bodies, credentials, SQL or personal data.
            app.Use(async (context, next) =>
            {
                try
                {
                    await next(context);
                }
                catch (Exception exception)
                {
                    Console.Error.WriteLine("Admission HTTP fixture exception type: " + exception.GetType().FullName);
                    throw;
                }
            });
            app.UseMiddleware<SecurityHeadersMiddleware>();
            app.UseRouting();
            app.UseAuthentication();
            app.UseRateLimiter();
            app.UseMiddleware<CsrfProtectionMiddleware>();
            app.UseAuthorization();

            // This login exists only in the isolated test host. The backend
            // still checks the real persisted fixture account and session.
            app.MapPost("/_review/admission-login/{userId:guid}/{sessionId:guid}",
                async (Guid userId, Guid sessionId, HttpContext context) =>
                {
                    await context.SignInAsync(CookieAuthenticationDefaults.AuthenticationScheme,
                        new ClaimsPrincipal(new ClaimsIdentity([
                            new Claim(ClaimTypes.NameIdentifier, userId.ToString()),
                            new Claim("session_id", sessionId.ToString())
                        ], CookieAuthenticationDefaults.AuthenticationScheme)));
                    return Results.NoContent();
                });
            app.MapControllers();
            await app.StartAsync();
            var address = app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single();
            return new AdmissionHttpHost(app, new Uri(address), fixture.Graph.WorkspaceId);
        }

        public async ValueTask DisposeAsync() => await App.DisposeAsync();
    }
}
