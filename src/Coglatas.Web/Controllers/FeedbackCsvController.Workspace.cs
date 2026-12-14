using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Web.Models;
using Microsoft.AspNetCore.Mvc;

namespace Coglatas.Web.Controllers;

public sealed partial class FeedbackCsvController
{
    private const string WorkspaceExports = "forms/{formId:guid}/workspace-publication/exports";
    private const string WorkspaceExport = WorkspaceExports + "/{id:guid}";

    [HttpPost(WorkspaceExports)]
    [RequiresAqProtectedIdempotencyKey]
    [RequestSizeLimit(4096)]
    [ProducesResponseType<ApiSuccessEnvelope<FeedbackCsvQueued>>(StatusCodes.Status202Accepted, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status400BadRequest, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status410Gone, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    public async Task<IActionResult> CreateWorkspaceExport(Guid formId, Guid versionId, FeedbackCsvRequest request, CancellationToken ct)
    {
        var key = AqProtectedIdempotencyKey.Read(Request.Headers);
        if (!key.IsSuccess)
            return Fail(key);
        if (workspaceExports is null)
            return WorkspaceExportsUnavailable();
        var result = await workspaceExports.CreateWorkspaceAsync(formId, versionId, request, key.Value!, HttpContext.TraceIdentifier, ct);
        return result.IsSuccess
            ? StatusCode(StatusCodes.Status202Accepted, new ApiSuccessEnvelope<FeedbackCsvQueued>(
                result.Value!.RequestId, result.Value.Data, []))
            : Fail(result);
    }

    [HttpGet(WorkspaceExports)]
    [ProducesResponseType<ApiSuccessEnvelope<FeedbackCsvHistoryPage>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    public async Task<IActionResult> GetWorkspaceExportHistory(Guid formId, Guid versionId, CancellationToken ct)
    {
        if (workspaceExports is null)
            return WorkspaceExportsUnavailable();
        var result = await workspaceExports.WorkspaceHistoryAsync(formId, versionId, ct);
        return result.IsSuccess ? Ok(ApiEnvelope.Success(HttpContext, result.Value!)) : Fail(result);
    }

    [HttpGet(WorkspaceExport)]
    [ProducesResponseType<ApiSuccessEnvelope<FeedbackCsvStatus>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status410Gone, "application/json")]
    public async Task<IActionResult> GetWorkspaceExport(Guid formId, Guid id, CancellationToken ct)
    {
        if (workspaceExports is null)
            return WorkspaceExportsUnavailable();
        var result = await workspaceExports.WorkspaceStatusAsync(formId, id, ct);
        return result.IsSuccess ? Ok(ApiEnvelope.Success(HttpContext, result.Value!)) : Fail(result);
    }

    [HttpPost(WorkspaceExport + "/retry")]
    [RequestSizeLimit(4096)]
    [ProducesResponseType<ApiSuccessEnvelope<FeedbackCsvStatus>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    public async Task<IActionResult> RunWorkspaceExport(Guid formId, Guid id, CancellationToken ct)
    {
        if (workspaceExports is null)
            return WorkspaceExportsUnavailable();
        var result = await workspaceExports.RunWorkspaceAsync(formId, id, ct);
        return result.IsSuccess ? Ok(ApiEnvelope.Success(HttpContext, result.Value!)) : Fail(result);
    }

    [HttpPost(WorkspaceExport + "/cancel")]
    [RequestSizeLimit(4096)]
    [ProducesResponseType<ApiSuccessEnvelope<FeedbackCsvStatus>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    public async Task<IActionResult> CancelWorkspaceExport(Guid formId, Guid id, CancellationToken ct)
    {
        if (workspaceExports is null)
            return WorkspaceExportsUnavailable();
        var result = await workspaceExports.CancelWorkspaceAsync(formId, id, ct);
        return result.IsSuccess
            ? Ok(ApiEnvelope.Success(HttpContext, new FeedbackCsvStatus(id, "cancelled", null)
            {
                AttemptCount = result.Value!.AttemptCount
            }))
            : Fail(result);
    }

    [HttpPost(WorkspaceExport + "/download-grants")]
    [RequiresAqProtectedIdempotencyKey]
    [RequestSizeLimit(4096)]
    [ProducesResponseType<ApiSuccessEnvelope<FeedbackCsvGrantReceipt>>(StatusCodes.Status201Created, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status400BadRequest, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status410Gone, "application/json")]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    public async Task<IActionResult> CreateWorkspaceExportGrant(Guid formId, Guid id, CancellationToken ct)
    {
        var key = AqProtectedIdempotencyKey.Read(Request.Headers);
        if (!key.IsSuccess)
            return Fail(key);
        if (workspaceExports is null)
            return WorkspaceExportsUnavailable();
        var result = await workspaceExports.GrantWorkspaceAsync(formId, id, key.Value!, HttpContext.TraceIdentifier, ct);
        return result.IsSuccess
            ? StatusCode(StatusCodes.Status201Created, new ApiSuccessEnvelope<FeedbackCsvGrantReceipt>(
                result.Value!.RequestId, result.Value.Data, []))
            : Fail(result);
    }

    [HttpGet(WorkspaceExport + "/download-grants/{grantId:guid}/content")]
    [ProducesResponseType<string>(StatusCodes.Status200OK, "text/csv")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status410Gone, "application/json")]
    public async Task<IActionResult> DownloadWorkspaceExport(Guid formId, Guid id, Guid grantId, CancellationToken ct)
    {
        if (workspaceExports is null)
            return WorkspaceExportsUnavailable();
        var result = await workspaceExports.DownloadWorkspaceAsync(formId, id, grantId, ct);
        return result.IsSuccess ? File(result.Value!.Content, "text/csv; charset=utf-8", "workspace-survey.csv") : Fail(result);
    }

    private IActionResult WorkspaceExportsUnavailable() => NotFound(ApiEnvelope.Error(HttpContext,
        StatusCodes.Status404NotFound, "NotFound", "The export is no longer available."));
}
