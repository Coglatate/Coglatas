using Coglatas.Web.Models;
using Coglatas.Web.Realtime;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace Coglatas.Web.Controllers;

[AqProtectedEndpoint]
[ApiController]
[Authorize]
[Route("api/v1/core/workspaces/{workspaceId:guid}/survey-forms/{formId:guid}/editor-presence")]
[ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
[ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status400BadRequest, "application/json")]
[ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status401Unauthorized, "application/json")]
[ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status404NotFound, "application/json")]
[ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status503ServiceUnavailable, "application/json")]
public sealed class AqWorkspaceEditorPresenceController(WorkspaceEditorPresence presence) : ControllerBase
{
    [HttpPut("/api/v1/core/workspaces/{workspaceId:guid}/survey-targets/{targetId:guid}/editor-presence")]
    [RequestSizeLimit(2048)]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    [ProducesResponseType<ProblemDetails>(StatusCodes.Status415UnsupportedMediaType, "application/problem+json")]
    [ProducesResponseType<ApiSuccessEnvelope<WorkspaceEditorCollaborator[]>>(StatusCodes.Status200OK, "application/json")]
    public Task<IActionResult> UpdateTarget(Guid workspaceId, Guid targetId, WorkspaceEditorHeartbeat request, CancellationToken token) =>
        UpdateAsync(workspaceId, targetId, request, token, forTarget: true);

    [HttpPut]
    [RequestSizeLimit(2048)]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    [ProducesResponseType<ProblemDetails>(StatusCodes.Status415UnsupportedMediaType, "application/problem+json")]
    [ProducesResponseType<ApiSuccessEnvelope<WorkspaceEditorCollaborator[]>>(StatusCodes.Status200OK, "application/json")]
    public Task<IActionResult> Update(Guid workspaceId, Guid formId, WorkspaceEditorHeartbeat request, CancellationToken token) =>
        UpdateAsync(workspaceId, formId, request, token, forTarget: false);

    private async Task<IActionResult> UpdateAsync(Guid workspaceId, Guid ownerId, WorkspaceEditorHeartbeat request,
        CancellationToken token, bool forTarget)
    {
        var result = await presence.UpdateAsync(workspaceId, ownerId, request, token, forTarget);
        if (result.IsSuccess)
            return Ok(ApiEnvelope.Success(HttpContext, result.Value));

        var error = result.ErrorDetail!;
        var status = error.Code switch
        {
            "NotFound" => StatusCodes.Status404NotFound,
            "PresenceUnavailable" => StatusCodes.Status503ServiceUnavailable,
            _ => StatusCodes.Status400BadRequest
        };
        return StatusCode(status, ApiEnvelope.Error(HttpContext, status, error.Code, error.Message));
    }
}
