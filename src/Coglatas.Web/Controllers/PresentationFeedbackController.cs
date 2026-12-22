using Coglatas.Application.SurveyFeedback;
using Coglatas.Web.Models;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace Coglatas.Web.Controllers;

[ApiController]
[Authorize]
[ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
[Route("api/v1/core")]
public sealed class PresentationFeedbackController(SurveyFeedbackService feedback, SurveyFeedbackInboxService inbox,
    SurveyFeedbackComparisonService comparison) : SurveyFeedbackControllerBase
{
    [HttpGet("me/presentation-feedback")]
    [ProducesResponseType<ApiSuccessEnvelope<FeedbackPage<PresentationWorkspace>>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status400BadRequest, "application/json")]
    public async Task<IActionResult> ListWorkspaces(string? cursor, int pageSize = 25,
        string? relation = null, CancellationToken cancellationToken = default) =>
        ToResponse(await feedback.WorkspacesAsync(cursor, pageSize, relation, cancellationToken));

    [HttpGet("feedback/inbox")]
    [ProducesResponseType<ApiSuccessEnvelope<FeedbackInboxPage>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status400BadRequest, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status404NotFound, "application/json")]
    public async Task<IActionResult> GetInbox(string? cursor, int pageSize = 25, Guid? presentationId = null,
        Guid? personRef = null, string? fieldKey = null, bool? isRead = null, bool? hasReport = null,
        string? visibility = null, string? reportStatus = null, CancellationToken cancellationToken = default) =>
        ToResponse(await inbox.ReadAsync(new FeedbackInboxFilters(presentationId, personRef, fieldKey, isRead,
            hasReport, visibility, reportStatus), cursor, pageSize, cancellationToken));

    [HttpGet("presentations/{presentationId:guid}/survey-targets/{targetId:guid}/feedback-report-count")]
    [ProducesResponseType<ApiSuccessEnvelope<TargetFeedbackReportCount>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status404NotFound, "application/json")]
    public async Task<IActionResult> GetTargetReportCount(Guid presentationId, Guid targetId, CancellationToken cancellationToken) =>
        ToResponse(await inbox.ReadTargetReportCountAsync(presentationId, targetId, cancellationToken));

    [HttpGet("events/{id:guid}/feedback-summary")]
    [ProducesResponseType<ApiSuccessEnvelope<FeedbackComparison>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status404NotFound, "application/json")]
    public async Task<IActionResult> GetComparison(Guid id, string? comparisonRef, long? policyVersion,
        CancellationToken cancellationToken) =>
        ToResponse(await comparison.CompareAsync(id, QueryFilter(comparisonRef, nameof(comparisonRef)),
            cancellationToken, policyVersion));

    [HttpGet("presentations/{id:guid}/feedback-summary")]
    [ProducesResponseType<ApiSuccessEnvelope<FeedbackSummary>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status400BadRequest, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status404NotFound, "application/json")]
    public async Task<IActionResult> GetSummary(Guid id, string? fieldKey, string? versionRef, CancellationToken cancellationToken,
        bool includeVersions = false, string? versionsAfter = null) =>
        ToResponse(await feedback.SummaryAsync(id, fieldKey, QueryFilter(versionRef, nameof(versionRef)), cancellationToken, includeVersions,
            QueryFilter(versionsAfter, nameof(versionsAfter))));

    [HttpGet("presentations/{id:guid}/feedback")]
    [ProducesResponseType<ApiSuccessEnvelope<FeedbackPage<FeedbackRow>>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status400BadRequest, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status404NotFound, "application/json")]
    public async Task<IActionResult> GetFeedback(Guid id, string? cursor, int pageSize = 25,
        string? fieldKey = null, string? visibility = null, string? versionRef = null,
        CancellationToken cancellationToken = default) =>
        ToResponse(await feedback.FeedbackAsync(id, cursor, pageSize, fieldKey, visibility, QueryFilter(versionRef, nameof(versionRef)), cancellationToken));

    // An explicit empty filter must not be treated as an unfiltered read.
    private string? QueryFilter(string? value, string name) =>
        value ?? (Request.Query.ContainsKey(name) ? string.Empty : null);
}
