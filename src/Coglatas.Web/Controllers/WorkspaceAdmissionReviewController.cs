using System.Text.Json.Serialization;
using Coglatas.Application.MembershipAdmission;
using Coglatas.Web.Configuration;
using Coglatas.Web.Models;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.AspNetCore.RateLimiting;

namespace Coglatas.Web.Controllers;

/// <summary>
/// Qualified deployment-origin input. Only a composition root may construct
/// this object from trusted configuration. Validate before committing issuance.
/// </summary>
public sealed class WorkspaceAdmissionTransportOrigin
{
    public WorkspaceAdmissionTransportOrigin(Uri origin)
    {
        WorkspaceAdmissionShareArtifact.ValidateTrustedOrigin(origin);
        Origin = origin;
    }

    public Uri Origin { get; }
}

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record WorkspaceAdmissionIssueInput(int RequestLimit, int ValidForDays);

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record WorkspaceAdmissionRevokeInput(long ExpectedLinkVersionNo);

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record WorkspaceAdmissionReviewSelection(Guid LinkId, Guid RequestId,
    long ExpectedRequestVersionNo, long ExpectedLinkVersionNo);

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record WorkspaceAdmissionReviewInput(bool? Approve, IReadOnlyList<WorkspaceAdmissionReviewSelection?>? Items);

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed class WorkspaceAdmissionTokenInput
{
    public string? Token { get; init; }

    public override string ToString() => nameof(WorkspaceAdmissionTokenInput);
}

/// <summary>Creation-only response; never use as a list or logging model.</summary>
public sealed class WorkspaceAdmissionIssuedShareResponse(WorkspaceAdmissionIssuedLink issued,
    WorkspaceAdmissionShareArtifact share)
{
    public Guid LinkId { get; } = issued.LinkId;
    public Guid WorkspaceId { get; } = issued.WorkspaceId;
    public int RequestLimit { get; } = issued.RequestLimit;
    public DateTimeOffset ExpiresAtUtc { get; } = issued.ExpiresAtUtc;
    public long VersionNo { get; } = issued.VersionNo;
    public string Url { get; } = share.Url;
    public string PngBase64 { get; } = share.PngBase64;

    public override string ToString() => nameof(WorkspaceAdmissionIssuedShareResponse);
}

/// <summary>
/// Replace automatic model-state response details with a fixed error before
/// the ApiController filter. Never echo a malformed credential or JSON key.
/// </summary>
[AttributeUsage(AttributeTargets.Class)]
public sealed class WorkspaceAdmissionInputBoundaryAttribute : ActionFilterAttribute
{
    public WorkspaceAdmissionInputBoundaryAttribute() => Order = -3000;

    public override void OnActionExecuting(ActionExecutingContext context)
    {
        if (!context.ModelState.IsValid)
            context.Result = new BadRequestObjectResult(ApiEnvelope.Error(context.HttpContext,
                StatusCodes.Status400BadRequest, "ValidationFailed", "The admission request is invalid."));
    }
}

/// <summary>
/// An explicit API-only antiforgery filter. AddControllers does not install
/// the MVC ViewFeatures implementation used by AutoValidateAntiforgeryToken.
/// The existing middleware remains an independent enforcement layer.
/// </summary>
[AttributeUsage(AttributeTargets.Class)]
public sealed class WorkspaceAdmissionAntiforgeryAttribute : Attribute, IAsyncAuthorizationFilter
{
    public async Task OnAuthorizationAsync(AuthorizationFilterContext context)
    {
        var http = context.HttpContext;
        if (HttpMethods.IsGet(http.Request.Method) || HttpMethods.IsHead(http.Request.Method) ||
            HttpMethods.IsOptions(http.Request.Method) || HttpMethods.IsTrace(http.Request.Method))
            return;

        var antiforgery = http.RequestServices.GetRequiredService<IAntiforgery>();
        try
        {
            await antiforgery.ValidateRequestAsync(http);
        }
        catch (AntiforgeryValidationException)
        {
            context.Result = new ObjectResult(ApiEnvelope.Error(http, StatusCodes.Status403Forbidden,
                "CsrfRejected", "A valid CSRF token is required."))
            {
                StatusCode = StatusCodes.Status403Forbidden
            };
        }
    }
}

/// <summary>
/// Candidate transport, deliberately excluded from normal MVC discovery.
/// An isolated qualification host opts in explicitly. No production DI,
/// migrations, endpoint inventory or activation change is made here.
/// </summary>
[NonController]
[ApiController]
[Authorize]
[WorkspaceAdmissionAntiforgery]
[WorkspaceAdmissionInputBoundary]
[ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
public sealed class WorkspaceAdmissionReviewController(WorkspaceAdmissionCommands commands,
    WorkspaceAdmissionQueries queries, WorkspaceAdmissionTransportOrigin origin) : ControllerBase
{
    [HttpGet("api/workspaces/{workspaceId:guid}/admission/links")]
    [EnableRateLimiting(HttpSecurityPolicy.AdminRateLimitPolicy)]
    public async Task<IActionResult> ListLinks(Guid workspaceId, [FromQuery] int take = 50,
        [FromQuery] DateTimeOffset? afterIssuedAtUtc = null, [FromQuery] Guid? afterLinkId = null,
        CancellationToken cancellationToken = default)
    {
        if (afterIssuedAtUtc.HasValue != afterLinkId.HasValue)
            return InvalidInput();

        var after = afterIssuedAtUtc.HasValue
            ? new WorkspaceAdmissionLinkCursor(afterIssuedAtUtc.Value, afterLinkId!.Value) : null;
        if (!WorkspaceAdmissionReadLimits.ValidLinkPage(take, after))
            return InvalidInput();

        var page = await queries.ListLinksAsync(workspaceId, take, after, cancellationToken);
        return page is null ? Unavailable() : Ok(ApiEnvelope.Success(HttpContext, page));
    }

    [HttpGet("api/workspaces/{workspaceId:guid}/admission/requests")]
    [EnableRateLimiting(HttpSecurityPolicy.AdminRateLimitPolicy)]
    public async Task<IActionResult> ListRequests(Guid workspaceId, [FromQuery] int take = 50,
        [FromQuery] DateTimeOffset? afterRequestedAtUtc = null, [FromQuery] Guid? afterLinkId = null,
        [FromQuery] Guid? afterRequestId = null, CancellationToken cancellationToken = default)
    {
        if (afterRequestedAtUtc.HasValue != afterLinkId.HasValue ||
            afterLinkId.HasValue != afterRequestId.HasValue)
            return InvalidInput();

        var after = afterRequestedAtUtc.HasValue
            ? new WorkspaceAdmissionRequestCursor(afterRequestedAtUtc.Value, afterLinkId!.Value, afterRequestId!.Value) : null;
        if (!WorkspaceAdmissionReadLimits.ValidRequestPage(take, after))
            return InvalidInput();

        var page = await queries.ListRequestsAsync(workspaceId, take, after, cancellationToken);
        return page is null ? Unavailable() : Ok(ApiEnvelope.Success(HttpContext, page));
    }

    [HttpPost("api/workspaces/{workspaceId:guid}/admission/links")]
    [EnableRateLimiting(HttpSecurityPolicy.AdminRateLimitPolicy)]
    [Consumes("application/json")]
    [RequestSizeLimit(1024)]
    public async Task<IActionResult> Issue(Guid workspaceId, WorkspaceAdmissionIssueInput input,
        CancellationToken cancellationToken)
    {
        var issued = await commands.IssueAsync(workspaceId, input.RequestLimit, input.ValidForDays, cancellationToken);
        if (issued is null)
            return Unavailable();

        // Configuration was validated before the command. If artifact rendering
        // fails after commit, no credential is returned and no retry is attempted.
        var share = WorkspaceAdmissionShareArtifact.Create(origin.Origin, issued.Token);
        return StatusCode(StatusCodes.Status201Created, ApiEnvelope.Success(HttpContext,
            new WorkspaceAdmissionIssuedShareResponse(issued, share)));
    }

    [HttpPost("api/workspaces/{workspaceId:guid}/admission/links/{linkId:guid}/revoke")]
    [EnableRateLimiting(HttpSecurityPolicy.AdminRateLimitPolicy)]
    [Consumes("application/json")]
    [RequestSizeLimit(1024)]
    public async Task<IActionResult> Revoke(Guid workspaceId, Guid linkId, WorkspaceAdmissionRevokeInput input,
        CancellationToken cancellationToken) =>
        await commands.RevokeAsync(workspaceId, linkId, input.ExpectedLinkVersionNo, cancellationToken)
            ? Ok(ApiEnvelope.Success(HttpContext, new { revoked = true })) : Unavailable();

    [HttpPost("api/workspaces/{workspaceId:guid}/admission/requests/review")]
    [EnableRateLimiting(HttpSecurityPolicy.AdminRateLimitPolicy)]
    [Consumes("application/json")]
    [RequestSizeLimit(16 * 1024)]
    public async Task<IActionResult> Review(Guid workspaceId, WorkspaceAdmissionReviewInput input,
        CancellationToken cancellationToken)
    {
        if (input.Approve is not { } approve || input.Items is not { Count: >= 1 and <= WorkspaceAdmissionReviewBatch.MaximumItems })
            return InvalidInput();

        var items = input.Items.Select(item => item is null ? null :
            new WorkspaceAdmissionReviewItem(item.LinkId, item.RequestId,
                item.ExpectedRequestVersionNo, item.ExpectedLinkVersionNo)).ToArray();
        if (!WorkspaceAdmissionReviewBatch.IsValid(items))
            return InvalidInput();

        return await commands.ReviewBatchAsync(workspaceId, approve, items, cancellationToken)
            ? Ok(ApiEnvelope.Success(HttpContext, new { reviewed = true })) : Unavailable();
    }

    [HttpPost("api/admission/own")]
    [EnableRateLimiting(HttpSecurityPolicy.InviteRateLimitPolicy)]
    [Consumes("application/json")]
    [RequestSizeLimit(1024)]
    public async Task<IActionResult> Own(WorkspaceAdmissionTokenInput input, CancellationToken cancellationToken)
    {
        if (Request.QueryString.HasValue)
            return Unavailable();

        var view = await queries.ReadOwnAsync(input.Token, cancellationToken);
        return view is null ? Unavailable() : Ok(ApiEnvelope.Success(HttpContext, view));
    }

    [HttpPost("api/admission/submit")]
    [EnableRateLimiting(HttpSecurityPolicy.InviteRateLimitPolicy)]
    [Consumes("application/json")]
    [RequestSizeLimit(1024)]
    public async Task<IActionResult> Submit(WorkspaceAdmissionTokenInput input, CancellationToken cancellationToken)
    {
        if (Request.QueryString.HasValue)
            return Unavailable();

        var receipt = await commands.SubmitAsync(input.Token, cancellationToken);
        return receipt is null ? Unavailable() : Ok(ApiEnvelope.Success(HttpContext,
            new { receipt.WorkspaceId, receipt.RequestId, Status = receipt.Status.ToString() }));
    }

    private IActionResult InvalidInput() => BadRequest(ApiEnvelope.Error(HttpContext,
        StatusCodes.Status400BadRequest, "ValidationFailed", "The admission request is invalid."));

    private IActionResult Unavailable() => NotFound(ApiEnvelope.Error(HttpContext,
        StatusCodes.Status404NotFound, "AdmissionUnavailable", "The admission request is unavailable."));
}
