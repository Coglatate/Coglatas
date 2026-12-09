using System.Globalization;
using Coglatas.Application.Auth;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Web.Configuration;
using Coglatas.Web.Controllers;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Authentication.OpenIdConnect;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.IdentityModel.Protocols.OpenIdConnect;
using Microsoft.IdentityModel.Tokens;

namespace Coglatas.Web.Security;

/// <summary>Server-configured, opt-in Google confidential OIDC client for the school pilot.</summary>
internal static class GoogleOidcHost
{
    internal const string StartPath = "/api/auth/google/start";
    internal const string CallbackPath = "/api/auth/google/callback";
    private const string Scheme = "Coglatas.GoogleOidc";
    private const string AuthorizationEndpoint = "https://accounts.google.com/o/oauth2/v2/auth";
    private const string FailurePath = "/app/login?external=failed";
    private const string ConnectionKey = "coglatas.connection";
    private const string RevisionKey = "coglatas.revision";
    private const string TenantKey = "coglatas.tenant";
    private const string IssuedKey = "coglatas.issued";
    private const string InviteKey = "coglatas.invite";
    private static readonly TimeSpan ChallengeLifetime = TimeSpan.FromMinutes(5);
    private static readonly object ChallengeMarker = new();
    private static readonly object ProjectedIdentity = new();

    internal static Settings? Configure(AuthenticationBuilder authentication, IConfiguration configuration)
    {
        // Persisted session authority remains available when initiation is off.
        // Disable/revise the DB connection to revoke existing external sessions.
        authentication.Services.AddScoped<IFederatedIdentityRepository, FederatedIdentityRepository>();
        if (!configuration.GetValue<bool>("Authentication:Google:Enabled"))
            return null;

        var connectionValue = configuration["Authentication:Google:ConnectionId"];
        var clientId = configuration["Authentication:Google:ClientId"];
        var secret = configuration["Authentication:Google:ClientSecret"];
        var publicOrigin = configuration["Authentication:Google:PublicOrigin"];
        if (!Guid.TryParse(connectionValue, out var connectionId) || connectionId == Guid.Empty ||
            string.IsNullOrWhiteSpace(clientId) || clientId.Length > 512 ||
            string.IsNullOrWhiteSpace(secret) ||
            !Uri.TryCreate(publicOrigin, UriKind.Absolute, out var origin) ||
            origin.Scheme != Uri.UriSchemeHttps || origin.IsLoopback ||
            origin.UserInfo.Length != 0 || origin.Query.Length != 0 ||
            origin.Fragment.Length != 0 || origin.AbsolutePath != "/")
            throw new InvalidOperationException("Google OIDC is enabled without a complete approved host configuration.");

        var settings = new Settings(connectionId, clientId, secret, origin.GetLeftPart(UriPartial.Authority));
        authentication.Services.AddSingleton(settings);
        // Remote framework diagnostic messages can include provider response
        // details. Record generic rejections rather than provider payloads.
        authentication.Services.AddLogging(logging =>
            logging.AddFilter("Microsoft.AspNetCore.Authentication.OpenIdConnect", LogLevel.None));
        authentication.Services.AddScoped<IFederatedAuthService, AuthService>();
        authentication.AddOpenIdConnect(Scheme, options =>
        {
            options.Authority = FederatedIdentityAdmission.GoogleIssuer;
            options.ClientId = settings.ClientId;
            options.ClientSecret = settings.ClientSecret;
            options.CallbackPath = CallbackPath;
            options.RemoteSignOutPath = PathString.Empty;
            options.SignedOutCallbackPath = PathString.Empty;
            options.SignInScheme = CookieAuthenticationDefaults.AuthenticationScheme;
            options.ResponseType = OpenIdConnectResponseType.Code;
            options.ResponseMode = OpenIdConnectResponseMode.Query;
            options.UsePkce = true;
            options.RequireHttpsMetadata = true;
            options.SaveTokens = false;
            options.GetClaimsFromUserInfoEndpoint = false;
            options.MapInboundClaims = false;
            options.TokenHandler = new GoogleSignedIdTokenHandler();
            options.RemoteAuthenticationTimeout = ChallengeLifetime;
            options.ProtocolValidator.RequireNonce = true;
            options.PushedAuthorizationBehavior = PushedAuthorizationBehavior.Disable;
            options.CorrelationCookie.SecurePolicy = CookieSecurePolicy.Always;
            options.NonceCookie.SecurePolicy = CookieSecurePolicy.Always;
            options.Scope.Clear();
            options.Scope.Add("openid");
            options.Scope.Add("email");
            options.Scope.Add("profile");

            options.TokenValidationParameters = new TokenValidationParameters
            {
                ValidateIssuer = true,
                ValidIssuers = [FederatedIdentityAdmission.GoogleIssuer, "accounts.google.com"],
                ValidateAudience = true,
                ValidAudience = settings.ClientId,
                ValidateLifetime = true,
                ValidateIssuerSigningKey = true,
                RequireSignedTokens = true,
                ValidAlgorithms = [SecurityAlgorithms.RsaSha256],
                RequireExpirationTime = true,
                ClockSkew = TimeSpan.FromMinutes(2)
            };
            options.Events = new OpenIdConnectEvents
            {
                OnRedirectToIdentityProvider = context =>
                {
                    if (!context.HttpContext.Items.TryGetValue(ChallengeMarker, out var marker) ||
                        !ReferenceEquals(marker, settings) ||
                        !settings.MatchesOrigin(context.Request) ||
                        !string.Equals(context.ProtocolMessage.IssuerAddress, AuthorizationEndpoint, StringComparison.Ordinal))
                    {
                        context.HandleResponse();
                        context.Response.StatusCode = StatusCodes.Status400BadRequest;
                        return Task.CompletedTask;
                    }

                    context.ProtocolMessage.RedirectUri = settings.RedirectUri;
                    context.ProtocolMessage.Prompt = "select_account";
                    context.ProtocolMessage.SetParameter("access_type", "online");
                    return Task.CompletedTask;
                },
                OnMessageReceived = context =>
                {
                    if (!HttpMethods.IsGet(context.Request.Method) || !settings.MatchesOrigin(context.Request))
                        context.Fail("External authentication rejected.");
                    return Task.CompletedTask;
                },
                OnTokenValidated = context => ProjectTokenAsync(context, settings),
                // OnTokenValidated is too early for provisioning: nonce and other
                // protocol checks can still fail. Only the completed ticket can
                // authorize the canonical application session.
                OnTicketReceived = context => CompleteAsync(context, settings),
                OnRemoteFailure = context =>
                {
                    context.HandleResponse();
                    context.HttpContext.RequestServices.GetRequiredService<ILoggerFactory>()
                        .CreateLogger("Coglatas.Web.Security.GoogleOidc")
                        .LogWarning("External authentication rejected.");
                    context.Response.Redirect(FailurePath);
                    return Task.CompletedTask;
                }
            };
        });
        return settings;
    }

    internal static void Map(WebApplication app, Settings? settings)
    {
        if (settings is null) return;
        app.MapPost(StartPath, StartAsync)
            .AllowAnonymous()
            .RequireRateLimiting(HttpSecurityPolicy.LoginRateLimitPolicy)
            .ExcludeFromDescription();
    }

    private static async Task<IResult> StartAsync(HttpContext context, Settings settings,
        ICurrentTenant tenant, IFederatedIdentityRepository identities, IUnitOfWork unitOfWork,
        IAntiforgery antiforgery, CancellationToken cancellationToken)
    {
        if (!settings.MatchesOrigin(context.Request) ||
            !tenant.IsAvailable || tenant.IsPlatformScope ||
            context.User.Identity?.IsAuthenticated == true)
            return Results.StatusCode(StatusCodes.Status403Forbidden);

        try
        {
            await antiforgery.ValidateRequestAsync(context);
        }
        catch (AntiforgeryValidationException)
        {
            return Results.StatusCode(StatusCodes.Status403Forbidden);
        }

        if (!context.Request.HasFormContentType)
            return Results.BadRequest();

        var form = await context.Request.ReadFormAsync(cancellationToken);
        var inviteValues = form["inviteToken"];
        if (form.Files.Count != 0 || inviteValues.Count > 1 ||
            (inviteValues.Count == 1 && (string.IsNullOrWhiteSpace(inviteValues[0]) || inviteValues[0]!.Length > 512)))
            return Results.BadRequest();

        var connection = await GetEligibleConnectionAsync(context, settings, tenant,
            identities, unitOfWork, cancellationToken);
        if (connection is null)
            return Results.NotFound();

        var properties = new AuthenticationProperties { RedirectUri = "/app/" };
        properties.Items[ConnectionKey] = connection.Id.ToString("D");
        properties.Items[RevisionKey] = connection.Revision.ToString("D");
        properties.Items[TenantKey] = tenant.TenantId.ToString("D");
        properties.Items[IssuedKey] = DateTimeOffset.UtcNow.ToUnixTimeSeconds().ToString(CultureInfo.InvariantCulture);
        // AuthenticationProperties are authenticated and encrypted by the
        // framework state formatter. Never put the invitation in a plain URL.
        if (inviteValues.Count == 1) properties.Items[InviteKey] = inviteValues[0];

        context.Items[ChallengeMarker] = settings;
        // The standard handler owns protected state and correlation cookies.
        // Return only its exact approved Location to the same-origin SPA.
        // This avoids weakening the existing form-action CSP.
        await context.ChallengeAsync(Scheme, properties);
        if (context.Response.HasStarted)
            return Results.Empty;

        var locations = context.Response.Headers.Location;
        var approved = context.Response.StatusCode == StatusCodes.Status302Found &&
            locations.Count == 1 && IsAllowedAuthorizationRedirect(context, locations[0]);
        var authorizationUrl = approved ? locations[0] : null;
        context.Response.Headers.Remove("Location");
        if (authorizationUrl is null)
            return Results.BadRequest();
        context.Response.StatusCode = StatusCodes.Status200OK;
        return Results.Json(new { authorizationUrl });
    }

    internal static async Task<bool> IsAvailableAsync(HttpContext context, Settings? settings,
        ICurrentTenant tenant, IFederatedIdentityRepository identities, IUnitOfWork unitOfWork,
        CancellationToken cancellationToken) =>
        await GetEligibleConnectionAsync(context, settings, tenant, identities, unitOfWork, cancellationToken) is not null;

    private static async Task<FederatedConnection?> GetEligibleConnectionAsync(
        HttpContext context, Settings? settings, ICurrentTenant tenant,
        IFederatedIdentityRepository identities, IUnitOfWork unitOfWork, CancellationToken cancellationToken)
    {
        // The runtime flag describes connection availability, not the
        // current user's authentication state. A subsequent SPA logout can
        // still offer Google sign-in; StartAsync rejects authenticated callers.
        if (settings is null || !settings.MatchesOrigin(context.Request) ||
            !tenant.IsAvailable || tenant.IsPlatformScope)
            return null;

        var connection = await unitOfWork.ExecuteInTransactionAsync(
            token => identities.GetConnectionForUpdateAsync(settings.ConnectionId, token), cancellationToken);
        return connection is { Enabled: true } && connection.Revision != Guid.Empty &&
            connection.TenantId == tenant.TenantId && connection.Id == settings.ConnectionId &&
            string.Equals(connection.Issuer, FederatedIdentityAdmission.GoogleIssuer, StringComparison.Ordinal) &&
            string.Equals(connection.ClientId, settings.ClientId, StringComparison.Ordinal) &&
            connection.AllowedHostedDomains is { Count: > 0 }
            ? connection : null;
    }

    private static Task ProjectTokenAsync(TokenValidatedContext context, Settings settings)
    {
        if (!settings.MatchesOrigin(context.Request) ||
            !TryReadBinding(context.Properties, settings, out var binding) ||
            !string.Equals(context.SecurityToken.Header.Alg, SecurityAlgorithms.RsaSha256, StringComparison.Ordinal) ||
            string.IsNullOrEmpty(context.SecurityToken.RawSignature))
        {
            context.Fail("External authentication rejected.");
            return Task.CompletedTask;
        }

        // The framework converts JsonWebToken into JwtSecurityToken without
        // copying the validated SigningKey. The strict token handler has already
        // required a validated RS256 signature before this event.
        var encodedPayload = context.SecurityToken.RawPayload;
        if (string.IsNullOrWhiteSpace(encodedPayload) || encodedPayload.Length > 24000)
        {
            context.Fail("External authentication rejected.");
            return Task.CompletedTask;
        }

        try
        {
            var payload = Base64UrlEncoder.DecodeBytes(encodedPayload);
            var identity = GoogleOidcClaimProjection.ProjectValidatedPayload(payload, binding.ConnectionId, binding.Revision);
            if (identity is null || !string.Equals(identity.Audience, settings.ClientId, StringComparison.Ordinal))
                context.Fail("External authentication rejected.");
            else
                context.HttpContext.Items[ProjectedIdentity] = identity;
        }
        catch (FormatException)
        {
            context.Fail("External authentication rejected.");
        }
        return Task.CompletedTask;
    }

    private static async Task CompleteAsync(TicketReceivedContext context, Settings settings)
    {
        // Prevent the remote handler from signing the provider principal into
        // the ordinary app cookie under any outcome.
        context.HandleResponse();
        var http = context.HttpContext;
        var tenant = http.RequestServices.GetRequiredService<ICurrentTenant>();
        if (!settings.MatchesOrigin(http.Request) ||
            !TryReadBinding(context.Properties, settings, out var binding) ||
            !tenant.IsAvailable || tenant.IsPlatformScope || tenant.TenantId != binding.TenantId ||
            !http.Items.TryGetValue(ProjectedIdentity, out var projected) ||
            projected is not VerifiedOidcIdentity identity ||
            identity.ConnectionId != binding.ConnectionId || identity.ConnectionRevision != binding.Revision)
        {
            http.Response.Redirect(FailurePath);
            return;
        }

        // Never silently replace an existing local account at callback time.
        var existing = await http.AuthenticateAsync(CookieAuthenticationDefaults.AuthenticationScheme);
        if (existing.Succeeded)
        {
            http.Response.Redirect(FailurePath);
            return;
        }

        var service = http.RequestServices.GetRequiredService<IFederatedAuthService>();
        var result = await service.SignInFederatedAsync(identity, binding.InviteToken, http.RequestAborted);
        if (!result.IsSuccess || result.Value is null)
        {
            http.Response.Redirect(FailurePath);
            return;
        }

        await AuthenticationCookieSignIn.SignInAsync(http, result.Value, allowRefresh: false);
        http.Response.Redirect("/app/");
    }

    private static bool TryReadBinding(AuthenticationProperties? properties, Settings settings, out Binding binding)
    {
        binding = null!;
        if (properties is null ||
            !properties.Items.TryGetValue(ConnectionKey, out var connectionValue) ||
            !Guid.TryParseExact(connectionValue, "D", out var connectionId) || connectionId != settings.ConnectionId ||
            !properties.Items.TryGetValue(RevisionKey, out var revisionValue) ||
            !Guid.TryParseExact(revisionValue, "D", out var revision) || revision == Guid.Empty ||
            !properties.Items.TryGetValue(TenantKey, out var tenantValue) ||
            !Guid.TryParseExact(tenantValue, "D", out var tenantId) || tenantId == Guid.Empty ||
            !properties.Items.TryGetValue(IssuedKey, out var issuedValue) ||
            !long.TryParse(issuedValue, NumberStyles.None, CultureInfo.InvariantCulture, out var issued))
            return false;

        var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        if (issued > now || issued < now - (long)ChallengeLifetime.TotalSeconds) return false;

        properties.Items.TryGetValue(InviteKey, out var inviteToken);
        if (inviteToken is not null && (string.IsNullOrWhiteSpace(inviteToken) || inviteToken.Length > 512))
            return false;

        binding = new Binding(connectionId, revision, tenantId, inviteToken);
        return true;
    }

    internal static bool IsAllowedAuthorizationRedirect(HttpContext context, string? location)
    {
        if (!HttpMethods.IsPost(context.Request.Method) || context.Request.Path != StartPath ||
            !context.Items.TryGetValue(ChallengeMarker, out var marker) || marker is not Settings settings ||
            !settings.MatchesOrigin(context.Request) ||
            !Uri.TryCreate(location, UriKind.Absolute, out var target) ||
            !string.Equals(target.GetLeftPart(UriPartial.Path), AuthorizationEndpoint, StringComparison.Ordinal) ||
            target.UserInfo.Length != 0 || target.Fragment.Length != 0)
            return false;

        var query = QueryHelpers.ParseQuery(target.Query);
        bool HasExact(string key, string expected) => query.TryGetValue(key, out var values) &&
            values.Count == 1 && string.Equals(values[0], expected, StringComparison.Ordinal);
        bool HasValue(string key) => query.TryGetValue(key, out var values) &&
            values.Count == 1 && !string.IsNullOrWhiteSpace(values[0]);

        return HasExact("client_id", settings.ClientId) && HasExact("redirect_uri", settings.RedirectUri) &&
            HasExact("response_type", "code") && HasExact("code_challenge_method", "S256") &&
            HasValue("state") && HasValue("nonce") && HasValue("code_challenge");
    }

    internal sealed class Settings(Guid connectionId, string clientId, string clientSecret, string origin)
    {
        internal Guid ConnectionId { get; } = connectionId;
        internal string ClientId { get; } = clientId;
        internal string ClientSecret { get; } = clientSecret;
        internal string RedirectUri => origin + CallbackPath;

        internal bool MatchesOrigin(HttpRequest request) =>
            request.IsHttps && !request.PathBase.HasValue &&
            string.Equals(request.Scheme + "://" + request.Host.ToUriComponent(), origin, StringComparison.OrdinalIgnoreCase);
    }

    private sealed class Binding(Guid connectionId, Guid revision, Guid tenantId, string? inviteToken)
    {
        internal Guid ConnectionId { get; } = connectionId;
        internal Guid Revision { get; } = revision;
        internal Guid TenantId { get; } = tenantId;
        internal string? InviteToken { get; } = inviteToken;
    }
}
