using System.Collections.Concurrent;
using System.IdentityModel.Tokens.Jwt;
using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Claims;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using Coglatas.Application.Auth;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Common.Tenancy;
using Coglatas.Domain.Enums;
using Coglatas.Infrastructure.Audit;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Infrastructure.Security;
using Coglatas.Web.Configuration;
using Coglatas.Web.Controllers;
using Coglatas.Web.Middleware;
using Coglatas.Web.Realtime;
using Coglatas.Web.Security;
using Coglatas.Web.Services;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Authentication.OpenIdConnect;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.IdentityModel.Protocols;
using Microsoft.IdentityModel.Protocols.OpenIdConnect;
using Microsoft.IdentityModel.Tokens;

namespace Coglatas.Tests.PostgreSql;

public sealed partial class FederatedIdentityPostgreSqlTests
{
    private const string HostOrigin = "https://portal.example.test";
    private const string HostClientId = "synthetic-client";
    private const string HostClientSecret = "synthetic-confidential-client-fixture";
    private const string RotatedHostClientSecret = "synthetic-rotated-confidential-client-fixture";
    private const string HostTokenEndpoint = "https://oauth2.googleapis.com/token";
    private const string HostAuthorizeEndpoint = "https://accounts.google.com/o/oauth2/v2/auth";
    private const string HostSuccessPath = "/app/";
    private const string HostFailurePath = "/app/login?external=failed";

    [PostgreSqlFact]
    public Task HostedOidcCodeFlowIssuesCanonicalCookieAndRejectsReplayAndRevokedSession() =>
        WithDatabase(async database =>
        {
            var graph = await SeedAsync(database, now: DateTimeOffset.UtcNow);
            await using var host = await OidcTestHost.CreateAsync(database, graph);
            using var browser = host.CreateBrowser();
            Assert.True((await browser.GetFromJsonAsync<HostAvailability>("/host-test/google-availability"))!.Available);

            using (var missingCsrf = await browser.PostAsync(GoogleOidcHost.StartPath,
                new FormUrlEncodedContent([new("inviteToken", Token)])))
                Assert.Equal(HttpStatusCode.Forbidden, missingCsrf.StatusCode);

            using (var unrelatedRedirect = await browser.GetAsync("/host-test/unsafe-redirect"))
                Assert.Equal(HttpStatusCode.BadRequest, unrelatedRedirect.StatusCode);

            var challenge = await StartChallengeAsync(browser, host.Provider, Token);
            using (var callback = await browser.GetAsync(challenge.Callback))
            {
                Assert.Equal(HttpStatusCode.Redirect, callback.StatusCode);
                Assert.Equal(HostSuccessPath, callback.Headers.Location?.OriginalString);
                Assert.Contains(callback.Headers.GetValues("Set-Cookie"),
                    value => value.StartsWith(".Coglatas.Auth=", StringComparison.Ordinal)
                             && value.Contains("secure", StringComparison.OrdinalIgnoreCase)
                             && value.Contains("httponly", StringComparison.OrdinalIgnoreCase));
                Assert.Equal("no-referrer", Assert.Single(callback.Headers.GetValues("Referrer-Policy")));
                host.AssertBoundedCookie(callback);
            }

            var userId = await ReadCanonicalUserAsync(browser);
            await AssertCommittedAsync(database, graph, userId);
            Assert.Equal(1, host.Provider.ExchangeCount);

            using (var replay = await browser.GetAsync(challenge.Callback))
            {
                Assert.Equal(HttpStatusCode.Redirect, replay.StatusCode);
                Assert.Equal(HostFailurePath, replay.Headers.Location?.OriginalString);
            }
            Assert.Equal(1, host.Provider.ExchangeCount);
            await AssertCommittedAsync(database, graph, userId);

            await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                UPDATE federated_identity_connections SET "Enabled"=false WHERE "Id"=@id
                """, ("id", graph.ConnectionId));
            Assert.False((await browser.GetFromJsonAsync<HostAvailability>("/host-test/google-availability"))!.Available);
            using (var revoked = await browser.GetAsync("/api/auth/host-test"))
                Assert.Equal(HttpStatusCode.Unauthorized, revoked.StatusCode);

            await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                UPDATE federated_identity_connections SET "Enabled"=true WHERE "Id"=@id
                """, ("id", graph.ConnectionId));
            using var returningBrowser = host.CreateBrowser();
            var returning = await StartChallengeAsync(returningBrowser, host.Provider, invite: null);
            using (var callback = await returningBrowser.GetAsync(returning.Callback))
            {
                Assert.Equal(HttpStatusCode.Redirect, callback.StatusCode);
                Assert.Equal(HostSuccessPath, callback.Headers.Location?.OriginalString);
            }
            Assert.Equal(userId, await ReadCanonicalUserAsync(returningBrowser));
            await using var verify = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            Assert.Equal(2, await verify.Sessions.CountAsync(session => session.UserId == userId));
            Assert.Equal(1L, await CountLinksAsync(database));
        });

    [PostgreSqlFact]
    public Task HostedOidcRejectsInvalidProtocolAndAdmissionWithoutProvisioning() =>
        WithDatabase(async database =>
        {
            var graph = await SeedAsync(database, now: DateTimeOffset.UtcNow);
            await using var host = await OidcTestHost.CreateAsync(database, graph);
            foreach (var mutation in new[]
            {
                "tampered-state", "missing-correlation", "wrong-nonce", "wrong-audience",
                "wrong-issuer", "bad-signature", "unsigned", "wrong-domain",
                "unverified-email", "stale-revision"
            })
            {
                using var browser = host.CreateBrowser();
                var challenge = await StartChallengeAsync(browser, host.Provider, Token, mutation);
                var previousExchanges = host.Provider.ExchangeCount;
                if (mutation == "stale-revision")
                {
                    await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                        UPDATE federated_identity_connections SET "Enabled"=false WHERE "Id"=@id;
                        UPDATE federated_identity_connections SET "Enabled"=true WHERE "Id"=@id
                        """, ("id", graph.ConnectionId));
                }

                using var foreignBrowser = host.CreateBrowser();
                var callbackBrowser = mutation == "missing-correlation" ? foreignBrowser : browser;
                using var response = await callbackBrowser.GetAsync(challenge.Callback);
                Assert.Equal(HttpStatusCode.Redirect, response.StatusCode);
                Assert.Equal(HostFailurePath, response.Headers.Location?.OriginalString);
                if (mutation is "tampered-state" or "missing-correlation")
                    Assert.Equal(previousExchanges, host.Provider.ExchangeCount);

                using var status = await callbackBrowser.GetAsync("/api/auth/host-test");
                Assert.Equal(HttpStatusCode.Unauthorized, status.StatusCode);
                await using var verify = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                Assert.False(await verify.Users.AnyAsync(user => user.NormalizedEmail == InviteEmail.ToUpperInvariant()));
                Assert.False(await verify.Sessions.AnyAsync());
                Assert.Equal(0L, await CountLinksAsync(database));
                Assert.Null((await verify.Invites.SingleAsync(invite => invite.Id == graph.Invite.Id)).AcceptedAt);
            }
        });

    [PostgreSqlFact]
    public Task HostedOidcCodeFlowUsesProtectedFileClientSecret() =>
        WithDatabase(async database =>
        {
            var graph = await SeedAsync(database, now: DateTimeOffset.UtcNow);
            var directory = Directory.CreateTempSubdirectory("oidc-host-secret-");
            try
            {
                var file = Path.Combine(directory.FullName, "credential");
                await File.WriteAllTextAsync(file, HostClientSecret + "\n", new UTF8Encoding(false));
                await using var host = await OidcTestHost.CreateAsync(database, graph, clientSecretFile: file);
                using var browser = host.CreateBrowser();
                var challenge = await StartChallengeAsync(browser, host.Provider, Token);
                using var callback = await browser.GetAsync(challenge.Callback);
                Assert.Equal(HttpStatusCode.Redirect, callback.StatusCode);
                Assert.Equal(HostSuccessPath, callback.Headers.Location?.OriginalString);
                host.AssertBoundedCookie(callback);
                var userId = await ReadCanonicalUserAsync(browser);
                await AssertCommittedAsync(database, graph, userId);
                // Synthetic provider checks the exact confidential client secret
                // at code redemption, not only the authorization URL.
                Assert.Equal(1, host.Provider.ExchangeCount);
            }
            finally
            {
                directory.Delete(recursive: true);
            }
        });

    [PostgreSqlFact]
    public Task HostedOidcSecretRotationRequiresHostRestartAndExplicitConnectionRevision() =>
        WithDatabase(async database =>
        {
            var graph = await SeedAsync(database, now: DateTimeOffset.UtcNow);
            var directory = Directory.CreateTempSubdirectory("oidc-rotation-");
            try
            {
                var file = Path.Combine(directory.FullName, "credential");
                var replacement = Path.Combine(directory.FullName, "replacement");
                await File.WriteAllTextAsync(file, HostClientSecret + "\n", new UTF8Encoding(false));
                await using var original = await OidcTestHost.CreateAsync(database, graph, clientSecretFile: file);

                // Replace the protected file, while the original process still
                // holds its startup credential and the provider accepts it.
                await File.WriteAllTextAsync(replacement, RotatedHostClientSecret + "\n", new UTF8Encoding(false));
                File.Move(replacement, file, overwrite: true);
                using var originalBrowser = original.CreateBrowser();
                var initial = await StartChallengeAsync(originalBrowser, original.Provider, Token);
                using (var callback = await originalBrowser.GetAsync(initial.Callback))
                {
                    Assert.Equal(HttpStatusCode.Redirect, callback.StatusCode);
                    Assert.Equal(HostSuccessPath, callback.Headers.Location?.OriginalString);
                    original.AssertBoundedCookie(callback);
                }
                var userId = await ReadCanonicalUserAsync(originalBrowser);
                await AssertCommittedAsync(database, graph, userId);
                Assert.Equal(1, original.Provider.ExchangeCount);

                // The provider stops accepting the old credential. The stale
                // host must not reload the file or provision a new session.
                original.Provider.AcceptClientSecret(RotatedHostClientSecret);
                using var staleBrowser = original.CreateBrowser();
                var stale = await StartChallengeAsync(staleBrowser, original.Provider, invite: null);
                using (var callback = await staleBrowser.GetAsync(stale.Callback))
                {
                    Assert.Equal(HttpStatusCode.Redirect, callback.StatusCode);
                    Assert.Equal(HostFailurePath, callback.Headers.Location?.OriginalString);
                    Assert.False(callback.Headers.TryGetValues("Set-Cookie", out var cookies) &&
                        cookies.Any(value => value.StartsWith(".Coglatas.Auth=", StringComparison.Ordinal)));
                }
                using (var denied = await staleBrowser.GetAsync("/api/auth/host-test"))
                    Assert.Equal(HttpStatusCode.Unauthorized, denied.StatusCode);
                Assert.Equal(2, original.Provider.ExchangeCount);
                await AssertCommittedAsync(database, graph, userId);

                // Provider credential rotation alone cannot revoke canonical
                // sessions; explicit persisted authority rotation is required.
                Assert.Equal(userId, await ReadCanonicalUserAsync(originalBrowser));
                await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                    UPDATE federated_identity_connections SET "Enabled"=false WHERE "Id"=@id
                    """, ("id", graph.ConnectionId));
                using (var revoked = await originalBrowser.GetAsync("/api/auth/host-test"))
                    Assert.Equal(HttpStatusCode.Unauthorized, revoked.StatusCode);
                await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                    UPDATE federated_identity_connections SET "Enabled"=true WHERE "Id"=@id
                    """, ("id", graph.ConnectionId));
                var revision = await ReadRevisionAsync(database, graph.ConnectionId);
                Assert.NotEqual(graph.Revision, revision);

                // Independently constructed host reads the new file at startup.
                // The replacement fixture accepts only the rotated credential.
                await using var renewed = await OidcTestHost.CreateAsync(database, graph,
                    clientSecretFile: file, providerClientSecret: RotatedHostClientSecret);
                using var renewedBrowser = renewed.CreateBrowser();
                var returning = await StartChallengeAsync(renewedBrowser, renewed.Provider, invite: null);
                using (var callback = await renewedBrowser.GetAsync(returning.Callback))
                {
                    Assert.Equal(HttpStatusCode.Redirect, callback.StatusCode);
                    Assert.Equal(HostSuccessPath, callback.Headers.Location?.OriginalString);
                    renewed.AssertBoundedCookie(callback);
                }
                Assert.Equal(userId, await ReadCanonicalUserAsync(renewedBrowser));
                Assert.Equal(1, renewed.Provider.ExchangeCount);
                using (var stillRevoked = await originalBrowser.GetAsync("/api/auth/host-test"))
                    Assert.Equal(HttpStatusCode.Unauthorized, stillRevoked.StatusCode);
                await using var verify = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                var sessions = await verify.Sessions.Where(session => session.UserId == userId).ToListAsync();
                Assert.Equal(2, sessions.Count);
                Assert.Single(sessions, session => session.FederatedConnectionRevision == graph.Revision);
                Assert.Single(sessions, session => session.FederatedConnectionRevision == revision);
                Assert.Equal(1L, await CountLinksAsync(database));
                Assert.Single(await verify.Users.Where(user => user.NormalizedEmail == InviteEmail.ToUpperInvariant()).ToListAsync());
            }
            finally
            {
                directory.Delete(recursive: true);
            }
        });

    private static async Task<Guid> ReadCanonicalUserAsync(HttpClient browser)
    {
        using var response = await browser.GetAsync("/api/auth/host-test");
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var result = await response.Content.ReadFromJsonAsync<HostIdentity>();
        Assert.NotNull(result);
        Assert.NotEqual(Guid.Empty, result.UserId);
        Assert.NotEqual(Guid.Empty, result.SessionId);
        Assert.Equal(SystemRole.User.ToString(), result.Role);
        return result.UserId;
    }

    private static async Task<HostChallenge> StartChallengeAsync(HttpClient browser,
        SyntheticGoogleProvider provider, string? invite, string mutation = "valid")
    {
        var csrf = await browser.GetFromJsonAsync<CsrfTokenResponse>("/api/security/csrf-token");
        Assert.NotNull(csrf);
        using var start = new HttpRequestMessage(HttpMethod.Post, GoogleOidcHost.StartPath);
        start.Content = new FormUrlEncodedContent(invite is null
            ? Array.Empty<KeyValuePair<string, string>>()
            : [new("inviteToken", invite)]);
        start.Headers.Add(SecurityOptions.CsrfHeaderName, csrf.Token);
        using var response = await browser.SendAsync(start);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Null(response.Headers.Location);
        Assert.Equal("no-referrer", Assert.Single(response.Headers.GetValues("Referrer-Policy")));
        Assert.Contains("no-store", response.Headers.CacheControl?.ToString() ?? "", StringComparison.Ordinal);
        var authorization = await response.Content.ReadFromJsonAsync<HostAuthorization>();
        Assert.NotNull(authorization);
        var target = new Uri(authorization.AuthorizationUrl, UriKind.Absolute);
        Assert.Equal(HostAuthorizeEndpoint, target.GetLeftPart(UriPartial.Path));
        var parameters = QueryHelpers.ParseQuery(target.Query);
        Assert.Equal("S256", parameters["code_challenge_method"].ToString());
        Assert.Equal("code", parameters["response_type"].ToString());
        Assert.Equal(HostOrigin + GoogleOidcHost.CallbackPath, parameters["redirect_uri"].ToString());
        Assert.Equal(HostClientId, parameters["client_id"].ToString());
        Assert.Equal(new[] { "email", "openid", "profile" },
            parameters["scope"].ToString().Split(' ', StringSplitOptions.RemoveEmptyEntries).OrderBy(scope => scope, StringComparer.Ordinal).ToArray());
        Assert.False(string.IsNullOrWhiteSpace(parameters["state"]));
        Assert.False(string.IsNullOrWhiteSpace(parameters["nonce"]));
        Assert.False(string.IsNullOrWhiteSpace(parameters["code_challenge"]));
        Assert.DoesNotContain(Token, target.OriginalString, StringComparison.Ordinal);
        Assert.DoesNotContain(HostClientSecret, target.OriginalString, StringComparison.Ordinal);
        Assert.DoesNotContain(RotatedHostClientSecret, target.OriginalString, StringComparison.Ordinal);

        var code = provider.IssueCode(parameters["nonce"].ToString(),
            parameters["code_challenge"].ToString(), mutation);
        var state = parameters["state"].ToString();
        if (mutation == "tampered-state") state += "invalid";
        return new HostChallenge(QueryHelpers.AddQueryString(GoogleOidcHost.CallbackPath,
            new Dictionary<string, string?> { ["code"] = code, ["state"] = state }));
    }

    private sealed record HostIdentity(Guid UserId, Guid SessionId, string Role);
    private sealed record HostChallenge(string Callback);
    private sealed record HostAuthorization(string AuthorizationUrl);
    private sealed record HostAvailability(bool Available);

    private sealed class OidcTestHost(WebApplication app, int port,
        X509Certificate2 certificate, SyntheticGoogleProvider provider, HttpClient backchannel) : IAsyncDisposable
    {
        public SyntheticGoogleProvider Provider { get; } = provider;
        public IServiceProvider Services => app.Services;

        private static X509Certificate2 CreateCertificate()
        {
            using var tlsKey = RSA.Create(2048);
            var certificateRequest = new CertificateRequest("CN=portal.example.test", tlsKey,
                HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
            var names = new SubjectAlternativeNameBuilder();
            names.AddDnsName("portal.example.test");
            certificateRequest.CertificateExtensions.Add(names.Build());
            certificateRequest.CertificateExtensions.Add(new X509BasicConstraintsExtension(false, false, 0, true));
            certificateRequest.CertificateExtensions.Add(new X509KeyUsageExtension(X509KeyUsageFlags.DigitalSignature, true));
            certificateRequest.CertificateExtensions.Add(new X509EnhancedKeyUsageExtension(
                new OidCollection { new("1.3.6.1.5.5.7.3.1") }, true));
            using var generated = certificateRequest.CreateSelfSigned(DateTimeOffset.UtcNow.AddMinutes(-5), DateTimeOffset.UtcNow.AddHours(2));
            return X509CertificateLoader.LoadPkcs12(generated.Export(X509ContentType.Pkcs12, ""), "");
        }

        public static async Task<OidcTestHost> CreateAsync(string database, Graph graph,
            LiveRealtimeClock? realtimeClock = null, string? clientSecretFile = null, string providerClientSecret = HostClientSecret)
        {
            var certificate = CreateCertificate();
            SyntheticGoogleProvider? provider = null;
            HttpClient? backchannel = null;
            WebApplication? app = null;
            try
            {
                provider = new SyntheticGoogleProvider();
                provider.AcceptClientSecret(providerClientSecret);
                backchannel = new HttpClient(provider, disposeHandler: false);
                app = BuildApplication(database, graph, certificate, provider, backchannel, clientSecretFile, realtimeClock);
                await app.StartAsync();
                var address = app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single();
                // Transfer ownership only after successful startup.
                return new OidcTestHost(app, new Uri(address).Port, certificate, provider, backchannel);
            }
            catch
            {
                try
                {
                    if (app is not null)
                        await app.DisposeAsync();
                }
                finally
                {
                    backchannel?.Dispose();
                    provider?.Dispose();
                    certificate.Dispose();
                }

                throw;
            }
        }

        // Resources remain owned by OidcTestHost for the entire Kestrel lifetime.
        // No captured disposable is released by this builder method.
        private static WebApplication BuildApplication(string database, Graph graph,
            X509Certificate2 certificate, SyntheticGoogleProvider provider, HttpClient backchannel, string? clientSecretFile,
            LiveRealtimeClock? realtimeClock)
        {
            var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = "Test" });
            builder.WebHost.UseKestrel().ConfigureKestrel(options =>
                options.Listen(IPAddress.Loopback, 0, listener => listener.UseHttps(certificate)));
            builder.Logging.ClearProviders();
            builder.Configuration.AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["Authentication:Google:Enabled"] = "true",
                ["Authentication:Google:ConnectionId"] = graph.ConnectionId.ToString("D"),
                ["Authentication:Google:ClientId"] = HostClientId,
                ["Authentication:Google:ClientSecret"] = clientSecretFile is null ? HostClientSecret : null,
                ["Authentication:Google:ClientSecretFile"] = clientSecretFile,
                ["Authentication:Google:PublicOrigin"] = HostOrigin,
                ["Tenancy:AppMode"] = "OnPremSingleTenant",
                ["Tenancy:TenantResolutionStrategy"] = "ConfigDefault",
                ["Tenancy:DefaultTenantSlug"] = graph.Tenant.Slug,
                ["Security:EnableCsrfProtection"] = "true"
            });

            var services = builder.Services;
            services.AddDataProtection().UseEphemeralDataProtectionProvider();
            services.AddHttpContextAccessor();
            services.AddScoped<CurrentTenantService>();
            services.AddScoped<ICurrentTenant>(sp => sp.GetRequiredService<CurrentTenantService>());
            services.AddScoped<ICurrentTenantAccessor>(sp => sp.GetRequiredService<CurrentTenantService>());
            services.Configure<TenancyOptions>(builder.Configuration.GetSection("Tenancy"));
            services.Configure<SecurityOptions>(builder.Configuration.GetSection("Security"));
            services.AddScoped<ITenantResolver, HttpTenantResolver>();
            services.AddDbContext<AppDbContext>(options => options.UseNpgsql(database));
            services.AddScoped<IUserRepository, UserRepository>();
            services.AddScoped<IInviteRepository, InviteRepository>();
            services.AddScoped<ITenantRepository, TenantRepository>();
            services.AddScoped<IWorkspaceRepository, WorkspaceRepository>();
            services.AddScoped<ISessionRepository, SessionRepository>();
            services.AddScoped<IUserSessionService, UserSessionService>();
            services.AddScoped<IReadOnlySessionAuthority, UserSessionService>();
            services.AddScoped<IAuthService, AuthService>();
            services.AddScoped<IUnitOfWork>(sp => new EfUnitOfWork(sp.GetRequiredService<AppDbContext>()));
            services.AddScoped<IAuditLogger, DbAuditLogger>();
            services.AddScoped<ICurrentUser, CurrentUserService>();
            services.AddScoped<IPasswordHasher, Pbkdf2PasswordHasher>();
            services.AddScoped<ITokenHasher, Sha256TokenHasher>();
            if (realtimeClock is null)
                services.AddSingleton<IClock, HostClock>();
            else
            {
                services.AddSingleton<IClock>(realtimeClock);
                ConfigureLiveRealtimeFixture(services, realtimeClock.MonitorEnabled, realtimeClock.DispatchEnabled);
                if (realtimeClock.CapacityMetrics is { } metrics)
                    services.AddScoped<IReadOnlySessionAuthority>(sp => new LiveCapacityAuthority(
                        (IReadOnlySessionAuthority)sp.GetRequiredService<IUserSessionService>(), metrics));
            }
            services.AddSingleton(new AuthSecurityOptions());
            services.AddScoped<DbSessionCookieAuthenticationEvents>();
            var security = new SecurityOptions();
            services.AddAntiforgery(options => HttpSecurityPolicy.ConfigureAntiforgery(options, security));
            services.AddRateLimiter(HttpSecurityPolicy.ConfigureRateLimiting);
            services.AddAuthorization();
            var authentication = services.AddAuthentication(CookieAuthenticationDefaults.AuthenticationScheme)
                .AddCookie(options =>
                {
                    HttpSecurityPolicy.ConfigureAuthenticationCookie(options, security);
                    options.EventsType = typeof(DbSessionCookieAuthenticationEvents);
                });
            var settings = GoogleOidcHost.Configure(authentication, builder.Configuration);
            Assert.NotNull(settings);
            // Only this test host substitutes provider metadata and transport.
            // The production scheme has no configurable discovery/token endpoint.
            services.Configure<OpenIdConnectOptions>("Coglatas.GoogleOidc", options =>
            {
                options.ConfigurationManager = new StaticConfigurationManager<OpenIdConnectConfiguration>(provider.Metadata);
                options.Backchannel = backchannel;
            });

            var app = builder.Build();
            app.UseMiddleware<SecurityHeadersMiddleware>();
            app.UseRouting();
            app.UseMiddleware<TenantResolutionMiddleware>();
            if (realtimeClock is not null)
            {
                app.UseWebSockets();
                app.UseMiddleware<RealtimeOriginMiddleware>();
            }
            app.UseAuthentication();
            app.UseRateLimiter();
            app.UseMiddleware<CsrfProtectionMiddleware>();
            app.UseAuthorization();
            GoogleOidcHost.Map(app, settings);
            if (realtimeClock is not null)
                app.MapHub<AppHub>("/hubs/app");
            app.MapGet("/host-test/google-availability", async (HttpContext context,
                ICurrentTenant tenant, IFederatedIdentityRepository identities, IUnitOfWork unitOfWork,
                CancellationToken cancellationToken) => Results.Json(new HostAvailability(
                    await GoogleOidcHost.IsAvailableAsync(context, settings, tenant,
                        identities, unitOfWork, cancellationToken))));
            app.MapGet("/api/security/csrf-token", (HttpContext context, IAntiforgery antiforgery) =>
                Results.Json(new CsrfTokenResponse(antiforgery.GetAndStoreTokens(context).RequestToken!, SecurityOptions.CsrfHeaderName)));
            app.MapGet("/api/auth/host-test", (HttpContext context) =>
                Results.Json(new HostIdentity(
                    Guid.Parse(context.User.FindFirstValue(ClaimTypes.NameIdentifier)!),
                    Guid.Parse(context.User.FindFirstValue("session_id")!),
                    context.User.FindFirstValue("system_role")!))).RequireAuthorization();
            app.MapGet("/host-test/unsafe-redirect", () => Results.Redirect("https://unapproved.example.test/"));

            return app;
        }

        public void AssertBoundedCookie(HttpResponseMessage response)
        {
            var value = Assert.Single(response.Headers.GetValues("Set-Cookie"),
                header => header.StartsWith(".Coglatas.Auth=", StringComparison.Ordinal));
            var cookie = Microsoft.Net.Http.Headers.SetCookieHeaderValue.Parse(value);
            var options = app.Services.GetRequiredService<Microsoft.Extensions.Options.IOptionsMonitor<CookieAuthenticationOptions>>()
                .Get(CookieAuthenticationDefaults.AuthenticationScheme);
            var ticket = options.TicketDataFormat.Unprotect(cookie.Value.ToString());
            Assert.NotNull(ticket);
            Assert.False(ticket.Properties.AllowRefresh);
            Assert.NotNull(ticket.Properties.IssuedUtc);
            Assert.NotNull(ticket.Properties.ExpiresUtc);
            var issued = ticket.Properties.IssuedUtc.Value;
            Assert.InRange(ticket.Properties.ExpiresUtc.Value, issued.AddMinutes(59), issued.AddHours(1).AddSeconds(1));
        }

        public HttpClient CreateBrowser()
        {
            var certificateBytes = certificate.RawData;
            var destinations = new Dictionary<(string Host, int Port), IPEndPoint>
            {
                [("portal.example.test", 443)] = new(IPAddress.Loopback, port)
            };
            var handler = new SocketsHttpHandler
            {
                AllowAutoRedirect = false,
                UseProxy = false,
                CookieContainer = new CookieContainer(),
                SslOptions = new SslClientAuthenticationOptions
                {
                    RemoteCertificateValidationCallback = (_, presented, _, errors) =>
                        presented is not null &&
                        (errors & SslPolicyErrors.RemoteCertificateNameMismatch) == 0 &&
                        presented.GetRawCertData().AsSpan().SequenceEqual(certificateBytes)
                },
                ConnectCallback = async (context, cancellationToken) =>
                {
                    if (!destinations.TryGetValue((context.DnsEndPoint.Host, context.DnsEndPoint.Port), out var target))
                        throw new InvalidOperationException("Synthetic browser cannot reach external endpoints.");
                    var socket = new Socket(target.AddressFamily, SocketType.Stream, ProtocolType.Tcp);
                    try
                    {
                        await socket.ConnectAsync(target, cancellationToken);
                        return new NetworkStream(socket, ownsSocket: true);
                    }
                    catch
                    {
                        socket.Dispose();
                        throw;
                    }
                }
            };
            return new HttpClient(handler) { BaseAddress = new Uri(HostOrigin), Timeout = TimeSpan.FromSeconds(20) };
        }

        public async ValueTask DisposeAsync()
        {
            try
            {
                await app.DisposeAsync();
            }
            finally
            {
                backchannel.Dispose();
                Provider.Dispose();
                certificate.Dispose();
            }
        }
    }

    private sealed class HostClock : IClock
    {
        public DateTimeOffset UtcNow => DateTimeOffset.UtcNow;
    }

    private sealed class SyntheticGoogleProvider : HttpMessageHandler
    {
        private readonly RSA _signingKey = RSA.Create(2048);
        private readonly RSA _wrongKey = RSA.Create(2048);
        private readonly ConcurrentDictionary<string, SyntheticGrant> _codes = new(StringComparer.Ordinal);
        private int _exchangeCount;
        private string _acceptedClientSecret = HostClientSecret;

        public SyntheticGoogleProvider()
        {
            Metadata = new OpenIdConnectConfiguration
            {
                Issuer = FederatedIdentityAdmission.GoogleIssuer,
                AuthorizationEndpoint = HostAuthorizeEndpoint,
                TokenEndpoint = HostTokenEndpoint
            };
            Metadata.SigningKeys.Add(new RsaSecurityKey(_signingKey) { KeyId = "synthetic-google-key" });
        }

        public OpenIdConnectConfiguration Metadata { get; }
        public int ExchangeCount => Volatile.Read(ref _exchangeCount);

        public void AcceptClientSecret(string secret) => Volatile.Write(ref _acceptedClientSecret, secret);

        public string IssueCode(string nonce, string challenge, string mutation)
        {
            var code = Guid.NewGuid().ToString("N");
            if (!_codes.TryAdd(code, new SyntheticGrant(nonce, challenge, mutation)))
                throw new InvalidOperationException("Duplicate synthetic authorization code.");
            return code;
        }

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            if (request.Method != HttpMethod.Post || request.RequestUri?.AbsoluteUri != HostTokenEndpoint ||
                request.Content is null)
                throw new InvalidOperationException("Unexpected synthetic provider request.");
            Interlocked.Increment(ref _exchangeCount);
            var form = QueryHelpers.ParseQuery("?" + await request.Content.ReadAsStringAsync(cancellationToken));
            if (!_codes.TryRemove(form["code"].ToString(), out var grant) ||
                form["client_id"].ToString() != HostClientId ||
                form["client_secret"].ToString() != Volatile.Read(ref _acceptedClientSecret) ||
                form["redirect_uri"].ToString() != HostOrigin + GoogleOidcHost.CallbackPath ||
                form["grant_type"].ToString() != "authorization_code" ||
                string.IsNullOrWhiteSpace(form["code_verifier"]) ||
                Base64UrlEncoder.Encode(SHA256.HashData(Encoding.ASCII.GetBytes(form["code_verifier"].ToString()))) != grant.Challenge)
                return new HttpResponseMessage(HttpStatusCode.BadRequest)
                    { Content = JsonContent.Create(new { error = "invalid_grant" }) };

            var now = DateTimeOffset.UtcNow;
            var payload = new JwtPayload
            {
                ["iss"] = grant.Mutation == "wrong-issuer" ? "https://unapproved.example.test" : FederatedIdentityAdmission.GoogleIssuer,
                ["sub"] = Subject,
                ["aud"] = grant.Mutation == "wrong-audience" ? "different-client" : HostClientId,
                ["azp"] = HostClientId,
                ["nonce"] = grant.Mutation == "wrong-nonce" ? "wrong-nonce" : grant.Nonce,
                ["iat"] = now.ToUnixTimeSeconds(),
                ["nbf"] = now.AddSeconds(-5).ToUnixTimeSeconds(),
                ["exp"] = now.AddMinutes(5).ToUnixTimeSeconds(),
                ["hd"] = grant.Mutation == "wrong-domain" ? "other.example.test" : "example.test",
                ["email"] = InviteEmail,
                ["email_verified"] = grant.Mutation != "unverified-email",
                ["name"] = "Synthetic user",
                ["role"] = "PlatformAdmin"
            };
            var signing = new RsaSecurityKey(grant.Mutation == "bad-signature" ? _wrongKey : _signingKey)
                { KeyId = "synthetic-google-key" };
            var idToken = grant.Mutation == "unsigned"
                ? Base64UrlEncoder.Encode("""{"alg":"none","typ":"JWT"}""") + "." + payload.Base64UrlEncode() + "."
                : new JwtSecurityTokenHandler().WriteToken(new JwtSecurityToken(
                    new JwtHeader(new SigningCredentials(signing, SecurityAlgorithms.RsaSha256)), payload));
            return new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = JsonContent.Create(new
                {
                    access_token = "synthetic-access-token",
                    id_token = idToken,
                    token_type = "Bearer",
                    expires_in = 300
                })
            };
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                _signingKey.Dispose();
                _wrongKey.Dispose();
            }
            base.Dispose(disposing);
        }

        private sealed record SyntheticGrant(string Nonce, string Challenge, string Mutation);
    }
}
