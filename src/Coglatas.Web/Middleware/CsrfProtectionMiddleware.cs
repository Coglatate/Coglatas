using Coglatas.Web.Configuration;
using Coglatas.Web.Models;
using Coglatas.Web.Realtime;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.Options;

namespace Coglatas.Web.Middleware;

public sealed class CsrfProtectionMiddleware(
    RequestDelegate next,
    IAntiforgery antiforgery,
    IOptions<SecurityOptions> securityOptions,
    ILogger<CsrfProtectionMiddleware> logger)
{
    private const string MethodNotAllowedEndpointDisplayName = "405 HTTP Method Not Supported";

    public async Task InvokeAsync(HttpContext context)
    {
        var publicSurvey = AqPublicRoutes.IsSurveySubmission(context.Request.Path);
        if ((!securityOptions.Value.EnableCsrfProtection && !publicSurvey) ||
            IsSafeMethod(context.Request.Method) ||
            IsVerifiedAppHubWebSocketConnect(context) ||
            IsMethodNotAllowedEndpoint(context))
        {
            await next(context);
            return;
        }

        // Authentication runs before this middleware.  PR06 command actions are
        // deliberately AllowAnonymous so their application services can return
        // the canonical typed 401 envelope.  Do not replace that response with
        // a CSRF 403 when no authenticated cookie exists.
        if ((IsPr06CommandPath(context.Request.Path.Value) ||
             ApiEnvelope.IsCanonicalCreatePath(context.Request.Path.Value)) &&
            context.User.Identity?.IsAuthenticated != true)
        {
            await next(context);
            return;
        }

        try
        {
            await antiforgery.ValidateRequestAsync(context);
        }
        catch (AntiforgeryValidationException ex)
        {
            if (publicSurvey || AqPublicRoutes.IsProtectedSurvey(context))
            {
                logger.LogWarning("Rejected survey mutation without a valid antiforgery token.");
                context.Response.StatusCode = StatusCodes.Status403Forbidden;
                await context.Response.WriteAsJsonAsync(ApiEnvelope.Error(
                    context, StatusCodes.Status403Forbidden, "CsrfRejected",
                    "A valid CSRF token is required."), context.RequestAborted);
                return;
            }

            var safeMethod = context.Request.Method
                .Replace("\r", string.Empty, StringComparison.Ordinal)
                .Replace("\n", string.Empty, StringComparison.Ordinal);
            var safePath = (context.Request.Path.Value ?? string.Empty)
                .Replace("\r", string.Empty, StringComparison.Ordinal)
                .Replace("\n", string.Empty, StringComparison.Ordinal);
            logger.LogWarning(
                ex,
                "Rejected unsafe request without a valid CSRF token: {Method} {Path}",
                safeMethod,
                safePath);
            context.Response.StatusCode = StatusCodes.Status403Forbidden;
            var path = context.Request.Path.Value;
            if (ApiEnvelope.IsCanonicalCreatePath(path))
            {
                await context.Response.WriteAsJsonAsync(ApiEnvelope.Error(
                    context,
                    StatusCodes.Status403Forbidden,
                    "CsrfRejected",
                    "A valid CSRF token is required."),
                    context.RequestAborted);
            }
            else if (IsPr06CommandPath(path))
            {
                var dependency = path?.Contains("/dependencies", StringComparison.OrdinalIgnoreCase) == true;
                await context.Response.WriteAsJsonAsync(new
                {
                    requestId = context.TraceIdentifier,
                    error = new
                    {
                        code = dependency ? "TASK_DEPENDENCY_CSRF_REQUIRED" : "GANTT_CSRF_REQUIRED",
                        message = "A valid CSRF token is required.",
                        target = (string?)null,
                        details = Array.Empty<object>(),
                        redactionApplied = false
                    }
                }, context.RequestAborted);
            }
            else
            {
                await context.Response.WriteAsJsonAsync(new { error = "A valid CSRF token is required." }, context.RequestAborted);
            }
            return;
        }

        await next(context);
    }

    // HTTP/2 WebSocket establishment is an extended CONNECT, not a form/API
    // mutation. The authenticated AppHub and its origin policy remain the
    // authority. Never classify a generic CONNECT or negotiate POST as safe.
    private bool IsVerifiedAppHubWebSocketConnect(HttpContext context) =>
        string.Equals(context.Request.Method, "CONNECT", StringComparison.Ordinal) &&
        string.Equals(context.Request.Protocol, "HTTP/2", StringComparison.Ordinal) &&
        string.Equals(context.Request.Path.Value, "/hubs/app", StringComparison.Ordinal) &&
        context.GetEndpoint()?.Metadata.GetMetadata<HubMetadata>()?.HubType == typeof(AppHub) &&
        context.Features.Get<IHttpExtendedConnectFeature>() is { IsExtendedConnect: true, Protocol: "websocket" } &&
        context.WebSockets.IsWebSocketRequest &&
        context.User.Identity?.IsAuthenticated == true &&
        context.Request.Headers.Origin.Count == 1 &&
        HttpSecurityPolicy.IsAllowedRealtimeOrigin(context.Request, securityOptions.Value);

    private static bool IsSafeMethod(string method)
    {
        return HttpMethods.IsGet(method) ||
               HttpMethods.IsHead(method) ||
               HttpMethods.IsOptions(method) ||
               HttpMethods.IsTrace(method);
    }

    // Endpoint routing selects this framework-owned terminal endpoint only when
    // the path is known but the request method is unsupported. Let it produce
    // the protocol-level 405 + Allow response instead of replacing it with a
    // CSRF 403. Supported unsafe endpoints still require antiforgery validation.
    private static bool IsMethodNotAllowedEndpoint(HttpContext context)
    {
        var endpoint = context.GetEndpoint();
        return endpoint?.Metadata.Count == 0 &&
               string.Equals(
                   endpoint.DisplayName,
                   MethodNotAllowedEndpointDisplayName,
                   StringComparison.Ordinal);
    }

    private static bool IsPr06CommandPath(string? path) =>
        NormalizePath(path).StartsWith("/api/tasks/", StringComparison.OrdinalIgnoreCase) &&
        (NormalizePath(path).EndsWith("/schedule", StringComparison.OrdinalIgnoreCase) ||
         NormalizePath(path).EndsWith("/progress", StringComparison.OrdinalIgnoreCase) ||
         NormalizePath(path).Contains("/dependencies", StringComparison.OrdinalIgnoreCase));

    private static string NormalizePath(string? path) =>
        path?.TrimEnd('/') ?? string.Empty;
}
