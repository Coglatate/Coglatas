using System.ComponentModel.DataAnnotations;
using System.Text.Json.Serialization;
using Coglatas.Application.Auth;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Common.Tenancy;
using Coglatas.Domain.Enums;
using Coglatas.Web.Configuration;
using Coglatas.Web.Models;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.Extensions.Options;

namespace Coglatas.Web.Controllers;

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed class SharedRegistrationInput
{
    [Required, RegularExpression("^[a-f0-9]{64}$")]
    public string Token { get; init; } = string.Empty;

    [Required, StringLength(120)]
    public string DisplayName { get; init; } = string.Empty;

    [Required, EmailAddress, StringLength(320)]
    public string Email { get; init; } = string.Empty;

    [Required, StringLength(1024, MinimumLength = 8)]
    public string Password { get; init; } = string.Empty;

    // A non-secret routing hint, never membership or invitation authority.
    public Guid? TenantId { get; init; }

    public override string ToString() => nameof(SharedRegistrationInput);
}

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed class SharedRegistrationJoinInput
{
    [Required, RegularExpression("^[a-f0-9]{64}$")]
    public string Token { get; init; } = string.Empty;

    public Guid? TenantId { get; init; }
}

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record SharedRegistrationIssueInput(
    [Range(1, 500)] int RegistrationLimit,
    [Range(1, 30)] int ValidForDays,
    bool EnableOwnSurveyAuthoring = false);

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record SharedRegistrationSettingsInput(
    long ExpectedVersionNo,
    [Range(1, 500)] int RegistrationLimit,
    [Range(1, 30)] int ValidForDays,
    bool? EnableOwnSurveyAuthoring = null);

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record SharedRegistrationRevokeInput(long ExpectedVersionNo);

[ApiController]
[Route("api/auth")]
[WorkspaceAdmissionAntiforgery]
[WorkspaceAdmissionInputBoundary]
[ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
public sealed class SharedRegistrationController(ISharedRegistrationService registration,
    ITenantRepository tenants, ICurrentTenantAccessor currentTenant, IOptions<TenancyOptions> tenancyOptions,
    IOptions<SecurityOptions> securityOptions) : ControllerBase
{
    [HttpPost("register-by-shared-link")]
    [AllowAnonymous]
    [EnableRateLimiting(HttpSecurityPolicy.SharedRegistrationRateLimitPolicy)]
    [Consumes("application/json")]
    [RequestSizeLimit(16 * 1024)]
    [ProducesResponseType(typeof(LoginResponse), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> Register(SharedRegistrationInput input, CancellationToken cancellationToken)
    {
        if (Request.QueryString.HasValue || User.Identity?.IsAuthenticated == true ||
            currentTenant.IsPlatformScope || input.TenantId == Guid.Empty)
            return Unavailable();

        var sessionResolution = SharedRegistrationTenantRouting.UsesSessionSelection(tenancyOptions.Value);
        var previousId = currentTenant.TenantId;
        var previousSlug = currentTenant.IsAvailable ? currentTenant.TenantSlug : null;

        // For host, configured-default, subdomain and development-header resolution,
        // the deployment-owned Tenant is authoritative. A supplied hint cannot override it.
        if (!sessionResolution && input.TenantId is { } fixedHint &&
            (!currentTenant.IsAvailable || currentTenant.TenantId != fixedHint))
            return Unavailable();

        // In session-selection mode a fresh anonymous browser need not have a
        // Tenant cookie. The hint selects only the scope of this request; the
        // repository still locks and checks the hashed link inside that exact Tenant.
        try
        {
            if (sessionResolution && input.TenantId is { } tenantId)
            {
                var tenant = await tenants.GetTenantAsync(tenantId, cancellationToken);
                if (tenant is null || tenant.DeletedAt.HasValue || tenant.Status != TenantStatus.Active ||
                    string.IsNullOrWhiteSpace(tenant.Slug))
                    return Unavailable();

                currentTenant.SetTenant(tenant.Id, tenant.Slug);
            }

            if (!currentTenant.IsAvailable || currentTenant.TenantId == Guid.Empty)
                return Unavailable();

            var result = await registration.RegisterBySharedLinkAsync(
                new SharedRegistrationRequest(input.Token, input.DisplayName, input.Email, input.Password),
                cancellationToken);
            if (!result.IsSuccess || result.Value is null)
                return Unavailable();

            // Both cookies are emitted only after committed enrollment. The Tenant
            // cookie uses the server-resolved slug, not any untrusted request string.
            if (sessionResolution && currentTenant.TenantSlug is { } slug)
                Response.Cookies.Append(tenancyOptions.Value.TenantCookieName, slug,
                    TenantCookiePolicy.Build(HttpContext, securityOptions.Value));

            await AuthenticationCookieSignIn.SignInAsync(HttpContext, result.Value);
            return Ok(result.Value);
        }
        finally
        {
            if (previousSlug is not null)
                currentTenant.SetTenant(previousId, previousSlug);
            else
                currentTenant.Clear();
        }
    }

    [HttpPost("preview-shared-link")]
    [AllowAnonymous]
    [EnableRateLimiting(HttpSecurityPolicy.SharedRegistrationPreviewRateLimitPolicy)]
    [Consumes("application/json")]
    [RequestSizeLimit(1024)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    public async Task<IActionResult> Preview(SharedRegistrationJoinInput input, CancellationToken cancellationToken)
    {
        if (Request.QueryString.HasValue || currentTenant.IsPlatformScope || input.TenantId == Guid.Empty)
            return Unavailable();

        var previousId = currentTenant.TenantId;
        var previousSlug = currentTenant.IsAvailable ? currentTenant.TenantSlug : null;
        var sessionSelection = SharedRegistrationTenantRouting.UsesSessionSelection(tenancyOptions.Value);
        if (!sessionSelection && input.TenantId is { } hint && previousId != hint)
            return Unavailable();

        try
        {
            if (sessionSelection && input.TenantId is { } tenantId)
            {
                var tenant = await tenants.GetTenantAsync(tenantId, cancellationToken);
                if (tenant is null || tenant.DeletedAt.HasValue || tenant.Status != TenantStatus.Active ||
                    string.IsNullOrWhiteSpace(tenant.Slug))
                    return Unavailable();

                currentTenant.SetTenant(tenant.Id, tenant.Slug);
            }

            if (!currentTenant.IsAvailable || currentTenant.TenantId == Guid.Empty)
                return Unavailable();

            var details = await registration.PreviewSharedLinkAsync(input.Token, cancellationToken);
            return details is null ? Unavailable() : Ok(ApiEnvelope.Success(HttpContext, details));
        }
        finally
        {
            if (previousSlug is not null)
                currentTenant.SetTenant(previousId, previousSlug);
            else
                currentTenant.Clear();
        }
    }

    [HttpPost("join-by-shared-link")]
    [Authorize]
    [EnableRateLimiting(HttpSecurityPolicy.SharedRegistrationRateLimitPolicy)]
    [Consumes("application/json")]
    [RequestSizeLimit(1024)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    public async Task<IActionResult> Join(SharedRegistrationJoinInput input, CancellationToken cancellationToken)
    {
        if (Request.QueryString.HasValue || !currentTenant.IsAvailable || currentTenant.IsPlatformScope ||
            currentTenant.TenantId == Guid.Empty || (input.TenantId is { } hint && hint != currentTenant.TenantId))
            return Unavailable();

        var result = await registration.JoinBySharedLinkAsync(input.Token, cancellationToken);
        return result.IsSuccess ? Ok(ApiEnvelope.Success(HttpContext, new { workspaceId = result.Value })) : Unavailable();
    }

    private IActionResult Unavailable() => NotFound(ApiEnvelope.Error(HttpContext, StatusCodes.Status404NotFound,
        "SharedRegistrationUnavailable", "Registration link or account is unavailable."));
}

[ApiController]
[Authorize]
[Route("api/workspaces/{workspaceId:guid}/registration-links")]
[WorkspaceAdmissionAntiforgery]
[WorkspaceAdmissionInputBoundary]
[ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
[EnableRateLimiting(HttpSecurityPolicy.AdminRateLimitPolicy)]
public sealed class SharedRegistrationLinksController(SharedRegistrationLinkManager manager, IConfiguration configuration,
    ICurrentTenant currentTenant, IOptions<TenancyOptions> tenancyOptions) : ControllerBase
{
    [HttpGet]
    [ProducesResponseType(typeof(ApiSuccessEnvelope<SharedRegistrationLinkPage>), StatusCodes.Status200OK)]
    public async Task<IActionResult> List(Guid workspaceId, [FromQuery] int page = 1,
        [FromQuery] int pageSize = 25, CancellationToken cancellationToken = default)
    {
        var result = await manager.ListAsync(workspaceId, page, pageSize, cancellationToken);
        return result is { IsSuccess: true, Value: { } value }
            ? Ok(ApiEnvelope.Success(HttpContext, value)) : Unavailable();
    }

    [HttpPost]
    [Consumes("application/json")]
    [RequestSizeLimit(1024)]
    [ProducesResponseType(typeof(ApiSuccessEnvelope<SharedRegistrationIssuedResponse>), StatusCodes.Status201Created)]
    public async Task<IActionResult> Issue(Guid workspaceId, SharedRegistrationIssueInput input,
        CancellationToken cancellationToken)
    {
        if (Request.QueryString.HasValue)
            return Unavailable();

        // Use the same captured scope as the authorized issuance command.
        var tenantId = SharedRegistrationTenantRouting.UsesSessionSelection(tenancyOptions.Value)
            ? currentTenant.TenantId : (Guid?)null;
        if (tenantId == Guid.Empty)
            return Unavailable();

        var result = await manager.IssueAsync(workspaceId, input.RegistrationLimit, input.ValidForDays,
            input.EnableOwnSurveyAuthoring, cancellationToken);
        if (!result.IsSuccess || result.Value is null)
            return Unavailable();

        // Never render a QR for an arbitrary submitted URL or unapproved Host.
        // A missing approved HTTPS/loopback origin does not discard a committed issuance.
        Uri.TryCreate($"{Request.Scheme}://{Request.Host.ToUriComponent()}", UriKind.Absolute, out var origin);
        var share = SharedRegistrationShareArtifact.TryCreate(origin, configuration["AllowedHosts"], result.Value.Token, tenantId);
        return StatusCode(StatusCodes.Status201Created, ApiEnvelope.Success(HttpContext,
            new SharedRegistrationIssuedResponse(result.Value, share, tenantId)));
    }

    [HttpPatch("{linkId:guid}")]
    [Consumes("application/json")]
    [RequestSizeLimit(1024)]
    [ProducesResponseType(typeof(ApiSuccessEnvelope<SharedRegistrationLinkMetadata>), StatusCodes.Status200OK)]
    public async Task<IActionResult> ChangeSettings(Guid workspaceId, Guid linkId, SharedRegistrationSettingsInput input,
        CancellationToken cancellationToken)
    {
        if (Request.QueryString.HasValue || input.ExpectedVersionNo <= 0)
            return Unavailable();

        var result = await manager.ChangeSettingsAsync(workspaceId, linkId, input.ExpectedVersionNo,
            input.RegistrationLimit, input.ValidForDays, input.EnableOwnSurveyAuthoring, cancellationToken);
        return result is { IsSuccess: true, Value: { } value }
            ? Ok(ApiEnvelope.Success(HttpContext, value)) : Unavailable();
    }

    [HttpPost("{linkId:guid}/revoke")]
    [Consumes("application/json")]
    [RequestSizeLimit(1024)]
    [ProducesResponseType(typeof(ApiSuccessEnvelope<SharedRegistrationLinkMetadata>), StatusCodes.Status200OK)]
    public async Task<IActionResult> Revoke(Guid workspaceId, Guid linkId, SharedRegistrationRevokeInput input,
        CancellationToken cancellationToken)
    {
        if (Request.QueryString.HasValue || input.ExpectedVersionNo <= 0)
            return Unavailable();

        var result = await manager.RevokeAsync(workspaceId, linkId, input.ExpectedVersionNo, cancellationToken);
        return result is { IsSuccess: true, Value: { } value }
            ? Ok(ApiEnvelope.Success(HttpContext, value)) : Unavailable();
    }

    private IActionResult Unavailable() => NotFound(ApiEnvelope.Error(HttpContext, StatusCodes.Status404NotFound,
        "SharedRegistrationLinkUnavailable", "Registration link is unavailable."));
}
