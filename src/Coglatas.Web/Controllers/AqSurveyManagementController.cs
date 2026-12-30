using Coglatas.Application.Common;
using Coglatas.Application.Files;
using Coglatas.Application.Forms.SurveyManagement;
using Coglatas.Application.SurveyFeedback;
using Coglatas.Web.Models;
using Coglatas.Web.SurveyFeedback;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.ModelBinding;

namespace Coglatas.Web.Controllers;

[AqProtectedEndpoint]
[ApiController]
[Authorize]
[Route("api/v1/core")]
[ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
[ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status400BadRequest, "application/json")]
[ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status401Unauthorized, "application/json")]
[ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status403Forbidden, "application/json")]
[ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status404NotFound, "application/json")]
[ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status500InternalServerError, "application/json")]
public sealed partial class AqSurveyManagementController(AqSurveyManagementService service, AqWorkspaceSurveyResultsService workspaceResults,
    WorkspaceSurveyExportRuntime? durableExports = null) : ControllerBase
{
    [HttpPost("events/{eventId:guid}/publish")]
    [ProducesResponseType<ApiSuccessEnvelope<AqEventPublication>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    public async Task<IActionResult> PublishDraftEvent(Guid eventId, CancellationToken ct) =>
        Respond(await service.PublishDraftEventAsync(eventId, ct));

    [HttpGet("events/{eventId:guid}/presentations")]
    [ProducesResponseType<ApiSuccessEnvelope<AqManagementPage<AqManagedPresentation>>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> Presentations(Guid eventId, CancellationToken ct, string? cursor = null, int pageSize = 25,
        string? search = null, string? order = null) => Respond(await service.ListPresentationsAsync(eventId, cursor, pageSize, ct, search, order));

    [HttpPost("events/{eventId:guid}/presentations")]
    [ProducesResponseType<ApiSuccessEnvelope<AqManagedPresentation>>(StatusCodes.Status201Created, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    [ProducesResponseType<ProblemDetails>(StatusCodes.Status415UnsupportedMediaType, "application/problem+json")]
    public async Task<IActionResult> CreatePresentation(Guid eventId, AqPresentationCreateRequest request, CancellationToken ct) =>
        Respond(await service.CreatePresentationAsync(eventId, request, ct), StatusCodes.Status201Created);

    [HttpGet("events/{eventId:guid}/presentations/{presentationId:guid}")]
    [ProducesResponseType<ApiSuccessEnvelope<AqManagedPresentation>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> Presentation(Guid eventId, Guid presentationId, CancellationToken ct) =>
        Respond(await service.GetPresentationAsync(eventId, presentationId, ct));

    [HttpPatch("events/{eventId:guid}/presentations/{presentationId:guid}")]
    [ProducesResponseType<ApiSuccessEnvelope<AqManagedPresentation>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    [ProducesResponseType<ProblemDetails>(StatusCodes.Status415UnsupportedMediaType, "application/problem+json")]
    public async Task<IActionResult> UpdatePresentation(Guid eventId, Guid presentationId,
        AqPresentationUpdateRequest request, CancellationToken ct) =>
        Respond(await service.UpdatePresentationAsync(eventId, presentationId, request, ct));

    [HttpGet("presentations/{presentationId:guid}/participants")]
    [ProducesResponseType<ApiSuccessEnvelope<AqParticipantSettings>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> Participants(Guid presentationId, CancellationToken ct) =>
        Respond(await service.GetParticipantsAsync(presentationId, ct));

    [HttpPut("presentations/{presentationId:guid}/participants")]
    [ProducesResponseType<ApiSuccessEnvelope<AqParticipantSettings>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    [ProducesResponseType<ProblemDetails>(StatusCodes.Status415UnsupportedMediaType, "application/problem+json")]
    public async Task<IActionResult> SetParticipants(Guid presentationId, AqParticipantUpdateRequest request, CancellationToken ct) =>
        Respond(await service.SetParticipantsAsync(presentationId, request, ct));

    [HttpGet("workspaces/{workspaceId:guid}/survey-appearance")]
    [ProducesResponseType<ApiSuccessEnvelope<AqWorkspaceAppearance>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    public async Task<IActionResult> WorkspaceAppearance(Guid workspaceId, CancellationToken ct) =>
        Respond(await service.ReadWorkspaceAppearanceAsync(workspaceId, ct));

    [HttpPut("workspaces/{workspaceId:guid}/survey-appearance")]
    [ProducesResponseType<ApiSuccessEnvelope<AqWorkspaceAppearance>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    public async Task<IActionResult> ReplaceWorkspaceAppearance(Guid workspaceId, AqAppearanceOverridesWrite request, CancellationToken ct) =>
        Respond(await service.WriteWorkspaceAppearanceAsync(workspaceId, request, ct));

    [HttpGet("events/{eventId:guid}/survey-appearance")]
    [ProducesResponseType<ApiSuccessEnvelope<AqEventAppearance>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    public async Task<IActionResult> EventAppearance(Guid eventId, CancellationToken ct) =>
        Respond(await service.ReadEventAppearanceAsync(eventId, ct));

    [HttpPut("events/{eventId:guid}/survey-appearance")]
    [ProducesResponseType<ApiSuccessEnvelope<AqEventAppearance>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    public async Task<IActionResult> ReplaceEventAppearance(Guid eventId, AqAppearanceOverridesWrite request, CancellationToken ct) =>
        Respond(await service.WriteEventAppearanceAsync(eventId, request, ct));

    [HttpGet("events/{eventId:guid}/reception-notice-subscription")]
    [ProducesResponseType<ApiSuccessEnvelope<AqReceptionNoticeSubscription>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> ReceptionNoticeSubscription(Guid eventId, CancellationToken ct)
    {
        Response.Headers.CacheControl = "no-store, private";
        return Respond(await service.ReadReceptionNoticeSubscriptionAsync(eventId, ct));
    }

    [HttpPut("events/{eventId:guid}/reception-notice-subscription")]
    [ProducesResponseType<ApiSuccessEnvelope<AqReceptionNoticeSubscription>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    public async Task<IActionResult> SetReceptionNoticeSubscription(
        Guid eventId, AqSetReceptionNoticeSubscriptionRequest request, CancellationToken ct)
    {
        Response.Headers.CacheControl = "no-store, private";
        return Respond(await service.SetReceptionNoticeSubscriptionAsync(eventId, request, ct));
    }

    [HttpGet("events/{eventId:guid}/feedback-settings")]
    [ProducesResponseType<ApiSuccessEnvelope<AqManagedEventSettings>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> EventSettings(Guid eventId, CancellationToken ct) =>
        Respond(await service.GetEventSettingsAsync(eventId, ct));

    [HttpGet("events/{eventId:guid}/program-readiness")]
    [ProducesResponseType<ApiSuccessEnvelope<AqProgramReadiness>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> ProgramReadiness(Guid eventId, CancellationToken ct) =>
        Respond(await service.GetProgramReadinessAsync(eventId, ct));

    [HttpGet("events/{eventId:guid}/lifecycle")]
    [ProducesResponseType<ApiSuccessEnvelope<AqEventLifecycle>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> EventLifecycle(Guid eventId, CancellationToken ct) =>
        Respond(await service.ReadEventLifecycleAsync(eventId, ct));

    [HttpGet("events/{eventId:guid}/management-history")]
    [ProducesResponseType<ApiSuccessEnvelope<AqManagementPage<AqEventManagementHistoryItem>>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> EventManagementHistory(Guid eventId, CancellationToken ct, string? cursor = null,
        int pageSize = 25) => Respond(await service.ReadEventManagementHistoryAsync(eventId, cursor, pageSize, ct));

    [HttpPatch("events/{eventId:guid}/lifecycle")]
    [ProducesResponseType<ApiSuccessEnvelope<bool>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    [ProducesResponseType<ProblemDetails>(StatusCodes.Status415UnsupportedMediaType, "application/problem+json")]
    public async Task<IActionResult> ChangeEventLifecycle(Guid eventId, AqChangeEventLifecycleRequest request, CancellationToken ct) =>
        Respond(await service.ChangeEventLifecycleAsync(eventId, request, ct));

    [HttpGet("events/{eventId:guid}/survey-capacity-health")]
    [ProducesResponseType<ApiSuccessEnvelope<AqEventCapacityHealth>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> SurveyCapacityHealth(Guid eventId, CancellationToken ct)
    {
        Response.Headers.CacheControl = "no-store, private";
        return Respond(await service.ReadEventCapacityHealthAsync(eventId, ct));
    }

    [HttpPatch("events/{eventId:guid}/feedback-settings")]
    [ProducesResponseType<ApiSuccessEnvelope<AqManagedEventSettings>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    [ProducesResponseType<ProblemDetails>(StatusCodes.Status415UnsupportedMediaType, "application/problem+json")]
    public async Task<IActionResult> UpdateEventSettings(Guid eventId, AqSettingsUpdateRequest request, CancellationToken ct) =>
        Respond(await service.UpdateEventSettingsAsync(eventId, request, ct));

    [HttpGet("presentations/{presentationId:guid}/feedback-settings")]
    [ProducesResponseType<ApiSuccessEnvelope<AqPresentationResultsSettings>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> PresentationResults(Guid presentationId, CancellationToken ct) =>
        Respond(await service.GetPresentationResultsAsync(presentationId, ct));

    [HttpPatch("presentations/{presentationId:guid}/feedback-settings")]
    [ProducesResponseType<ApiSuccessEnvelope<AqPresentationResultsSettings>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    [ProducesResponseType<ProblemDetails>(StatusCodes.Status415UnsupportedMediaType, "application/problem+json")]
    public async Task<IActionResult> UpdatePresentationResults(Guid presentationId,
        AqPresentationResultsUpdateRequest request, CancellationToken ct) =>
        Respond(await service.UpdatePresentationResultsAsync(presentationId, request, ct));

    [HttpGet("forms")]
    [ProducesResponseType<ApiSuccessEnvelope<AqEventFormCatalogue>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> Forms([FromQuery] Guid eventId, CancellationToken ct, string? cursor = null,
        int pageSize = 25, string? state = null, Guid? selectedFormId = null) =>
        Respond(await service.ListFormsAsync(eventId, cursor, pageSize, ct, state, selectedFormId));

    [HttpPatch("events/{eventId:guid}/forms/{formId:guid}/lifecycle")]
    [ProducesResponseType<ApiSuccessEnvelope<bool>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    [ProducesResponseType<ProblemDetails>(StatusCodes.Status415UnsupportedMediaType, "application/problem+json")]
    public async Task<IActionResult> ChangeProjectFormLifecycle(Guid eventId, Guid formId,
        AqChangeProjectFormLifecycleRequest request, CancellationToken ct) =>
        Respond(await service.ChangeProjectFormLifecycleAsync(eventId, formId, request, ct));

    [HttpGet("projects/aq-event-creation-access")]
    [ProducesResponseType<ApiSuccessEnvelope<AqProjectEventCreationAccess>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> ProjectEventCreationAccess(
        [FromQuery] Guid projectId, [FromQuery] Guid workspaceId, CancellationToken ct) =>
        Respond(await service.GetProjectEventCreationAccessAsync(workspaceId, projectId, ct));

    [HttpGet("forms/{formId:guid}/workspace-sharing")]
    [ProducesResponseType<ApiSuccessEnvelope<AqWorkspaceSurveySharing>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> WorkspaceSurveySharing(Guid formId, CancellationToken ct) =>
        Respond(await service.ReadWorkspaceSurveySharingAsync(formId, ct));

    [HttpPut("forms/{formId:guid}/workspace-sharing")]
    [ProducesResponseType<ApiSuccessEnvelope<AqWorkspaceSurveySharing>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    [ProducesResponseType<ProblemDetails>(StatusCodes.Status415UnsupportedMediaType, "application/problem+json")]
    public async Task<IActionResult> ChangeWorkspaceSurveySharing(Guid formId,
        AqChangeWorkspaceSurveySharingRequest request, CancellationToken ct) =>
        Respond(await service.ChangeWorkspaceSurveySharingAsync(formId, request, ct));

    [HttpGet("forms/workspace-access")]
    [ProducesResponseType<ApiSuccessEnvelope<AqWorkspaceSurveyAccess>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> WorkspaceSurveyAccess([FromQuery] Guid workspaceId, CancellationToken ct,
        [FromQuery] bool templateManagement = false) =>
        Respond(await service.GetWorkspaceSurveyAccessAsync(workspaceId, ct, templateManagement));

    [HttpGet("workspaces/{workspaceId:guid}/survey-forms")]
    [ProducesResponseType<ApiSuccessEnvelope<AqManagementPage<AqFormSummary>>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> WorkspaceForms(Guid workspaceId, CancellationToken ct, string? cursor = null,
        int pageSize = 25, string? search = null, string? state = null, bool createdByMe = false, string? sort = null,
        string? reception = null) =>
        Respond(await service.ListWorkspaceFormsAsync(workspaceId, cursor, pageSize, ct, search, state, createdByMe, sort, reception));

    [HttpGet("workspaces/{workspaceId:guid}/scoped-survey-forms")]
    [ProducesResponseType<ApiSuccessEnvelope<AqManagementPage<AqFormSummary>>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> ScopedSurveyForms(Guid workspaceId, [FromQuery, BindRequired] string ownerType,
        [FromQuery, BindRequired] Guid ownerId, CancellationToken ct, string? cursor = null, int pageSize = 25,
        string? state = null) =>
        Respond(await service.ListScopedSurveyFormsAsync(workspaceId, ownerType, ownerId, cursor, pageSize, state, ct));

    [HttpPatch("workspaces/{workspaceId:guid}/scoped-survey-forms/{formId:guid}/lifecycle")]
    [ProducesResponseType<ApiSuccessEnvelope<bool>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    [ProducesResponseType<ProblemDetails>(StatusCodes.Status415UnsupportedMediaType, "application/problem+json")]
    public async Task<IActionResult> ChangeScopedSurveyLifecycle(Guid workspaceId, Guid formId,
        AqChangeProjectFormLifecycleRequest request, CancellationToken ct) =>
        Respond(await service.ChangeScopedSurveyLifecycleAsync(workspaceId, formId, request, ct));

    [HttpGet("workspaces/{workspaceId:guid}/survey-forms/{formId:guid}")]
    [ProducesResponseType<ApiSuccessEnvelope<AqFormSummary>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> WorkspaceForm(Guid workspaceId, Guid formId, CancellationToken ct) =>
        Respond(await service.ReadWorkspaceFormAsync(workspaceId, formId, ct));

    [HttpPatch("workspaces/{workspaceId:guid}/survey-forms/{formId:guid}/lifecycle")]
    [ProducesResponseType<ApiSuccessEnvelope<bool>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    [ProducesResponseType<ProblemDetails>(StatusCodes.Status415UnsupportedMediaType, "application/problem+json")]
    public async Task<IActionResult> ChangeWorkspaceFormLifecycle(Guid workspaceId, Guid formId,
        AqChangeWorkspaceFormLifecycleRequest request, CancellationToken ct) =>
        Respond(await service.ChangeWorkspaceFormLifecycleAsync(workspaceId, formId, request, ct));

    [HttpPatch("forms/{formId:guid}/metadata")]
    [ProducesResponseType<ApiSuccessEnvelope<AqFormSummary>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    [ProducesResponseType<ProblemDetails>(StatusCodes.Status415UnsupportedMediaType, "application/problem+json")]
    public async Task<IActionResult> UpdateWorkspaceSurveyMetadata(Guid formId, AqUpdateWorkspaceSurveyMetadataRequest request,
        CancellationToken ct) => Respond(await service.UpdateWorkspaceSurveyMetadataAsync(formId, request, ct));

    [HttpGet("forms/{formId:guid}/history")]
    [ProducesResponseType<ApiSuccessEnvelope<AqManagementPage<AqFormHistoryItem>>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> FormHistory(Guid formId, CancellationToken ct, string? category = null,
        string? cursor = null, int pageSize = 25) =>
        Respond(await service.ReadFormHistoryAsync(formId, category, cursor, pageSize, ct));

    [HttpGet("forms/{formId:guid}/history/publications/{publicationId:guid}")]
    [ProducesResponseType<ApiSuccessEnvelope<AqVersionDetail>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> FormHistoryPublication(Guid formId, Guid publicationId, CancellationToken ct) =>
        Respond(await service.ReadFormHistoryPublicationAsync(formId, publicationId, ct));

    [HttpPost("forms")]
    [ProducesResponseType<ApiSuccessEnvelope<AqFormCreated>>(StatusCodes.Status201Created, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    [ProducesResponseType<ProblemDetails>(StatusCodes.Status415UnsupportedMediaType, "application/problem+json")]
    public async Task<IActionResult> CreateForm(AqCreateFormRequest request, CancellationToken ct) =>
        Respond(await service.CreateFormAsync(request, ct), StatusCodes.Status201Created);

    [HttpGet("survey-templates")]
    [ProducesResponseType<ApiSuccessEnvelope<AqManagementPage<AqTemplateSummary>>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> SurveyTemplates(string scopeType, Guid scopeId, CancellationToken ct,
        string? cursor = null, int pageSize = 25, string? search = null, string? sort = null) =>
        Respond(await service.ListTemplatesAsync(new(scopeType, scopeId), cursor, pageSize, ct, search, sort));

    [HttpGet("survey-templates/{templateId:guid}/versions")]
    [ProducesResponseType<ApiSuccessEnvelope<AqManagementPage<AqTemplateVersionSummary>>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> SurveyTemplateVersions(Guid templateId, CancellationToken ct,
        string? cursor = null, int pageSize = 25) =>
        Respond(await service.ListTemplateVersionsAsync(templateId, cursor, pageSize, ct));

    [HttpGet("survey-templates/{templateId:guid}/versions/{versionId:guid}")]
    [ProducesResponseType<ApiSuccessEnvelope<AqTemplateVersionPreview>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> SurveyTemplatePreview(Guid templateId, Guid versionId, CancellationToken ct) =>
        Respond(await service.ReadTemplatePreviewAsync(templateId, versionId, ct));

    [HttpPost("survey-templates")]
    [ProducesResponseType<ApiSuccessEnvelope<AqTemplateSummary>>(StatusCodes.Status201Created, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    [ProducesResponseType<ProblemDetails>(StatusCodes.Status415UnsupportedMediaType, "application/problem+json")]
    public async Task<IActionResult> PublishSurveyTemplate(AqTemplatePublishRequest request, CancellationToken ct) =>
        Respond(await service.PublishTemplateAsync(null, request, ct), StatusCodes.Status201Created);

    [HttpPost("survey-templates/{templateId:guid}/versions")]
    [ProducesResponseType<ApiSuccessEnvelope<AqTemplateSummary>>(StatusCodes.Status201Created, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    [ProducesResponseType<ProblemDetails>(StatusCodes.Status415UnsupportedMediaType, "application/problem+json")]
    public async Task<IActionResult> PublishSurveyTemplateVersion([FromRoute] Guid templateId, AqTemplatePublishRequest request, CancellationToken ct) =>
        Respond(await service.PublishTemplateAsync(templateId, request, ct), StatusCodes.Status201Created);

    [HttpPost("survey-templates/{templateId:guid}/retire")]
    [ProducesResponseType<ApiSuccessEnvelope<AqTemplateSummary>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    [ProducesResponseType<ProblemDetails>(StatusCodes.Status415UnsupportedMediaType, "application/problem+json")]
    public async Task<IActionResult> RetireSurveyTemplate(Guid templateId, AqTemplateRetireRequest request, CancellationToken ct) =>
        Respond(await service.RetireTemplateAsync(templateId, request, ct));

    [HttpGet("forms/{formId:guid}/question-draft")]
    [ProducesResponseType<ApiSuccessEnvelope<AqQuestionDraft>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> CommonQuestionDraft(Guid formId, CancellationToken ct) =>
        Respond(await service.GetQuestionDraftAsync(formId, false, ct));

    [HttpGet("forms/{formId:guid}/design-image-candidates/{fileObjectId:guid}/versions/{versionId:guid}")]
    [ProducesResponseType<Stream>(StatusCodes.Status200OK, "image/png", "image/jpeg")]
    public async Task<IActionResult> WorkspaceSurveyDesignImageCandidate(
        Guid formId, Guid fileObjectId, Guid versionId, CancellationToken ct) =>
        DesignImageCandidate(await service.ReadWorkspaceSurveyDesignImageCandidateAsync(formId, fileObjectId, versionId, ct));

    [HttpPost("forms/{formId:guid}/question-draft/branch-preview")]
    [ProducesResponseType<ApiSuccessEnvelope<AqBranchPreview>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    [ProducesResponseType<ProblemDetails>(StatusCodes.Status415UnsupportedMediaType, "application/problem+json")]
    public async Task<IActionResult> PreviewCommonDraftBranches(Guid formId, AqBranchPreviewRequest request, CancellationToken ct) =>
        Respond(await service.PreviewDraftBranchesAsync(formId, false, request, ct));

    [HttpPost("forms/{formId:guid}/branch-review-snapshots")]
    [ProducesResponseType<ApiSuccessEnvelope<AqBranchReviewSnapshotSummary>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    [ProducesResponseType<ProblemDetails>(StatusCodes.Status415UnsupportedMediaType, "application/problem+json")]
    public async Task<IActionResult> FreezeBranchReviewSnapshot(
        Guid formId, AqFreezeBranchReviewSnapshotRequest request, CancellationToken ct) =>
        Respond(await service.FreezeBranchReviewSnapshotAsync(formId, request, ct));

    [HttpGet("forms/{formId:guid}/versions/{versionId:guid}/branch-graphs")]
    [ProducesResponseType<ApiSuccessEnvelope<AqManagementPage<AqCommonBranchGraphVersion>>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> CommonBranchGraphs(Guid formId, Guid versionId, CancellationToken ct,
        string? cursor = null, int pageSize = 25) =>
        Respond(await service.ListCommonBranchGraphsAsync(formId, versionId, cursor, pageSize, ct));

    [HttpPost("forms/{formId:guid}/versions/{versionId:guid}/branch-graphs")]
    [ProducesResponseType<ApiSuccessEnvelope<AqCommonBranchGraphVersion>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    [ProducesResponseType<ProblemDetails>(StatusCodes.Status415UnsupportedMediaType, "application/problem+json")]
    public async Task<IActionResult> BindCommonBranchGraph(
        Guid formId, Guid versionId, AqBindCommonBranchGraphRequest request, CancellationToken ct) =>
        Respond(await service.BindCommonBranchGraphAsync(formId, versionId, request, ct));

    [HttpGet("forms/{formId:guid}/branch-review-snapshots")]
    [ProducesResponseType<ApiSuccessEnvelope<AqBranchReviewSnapshotPage>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> BranchReviewSnapshots(Guid formId, CancellationToken ct,
        string? cursor = null, int pageSize = 25) =>
        Respond(await service.ListBranchReviewSnapshotsAsync(formId, cursor, pageSize, ct));

    [HttpGet("forms/{formId:guid}/branch-review-snapshots/{snapshotId:guid}")]
    [ProducesResponseType<ApiSuccessEnvelope<AqBranchReviewSnapshotDetail>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    public async Task<IActionResult> BranchReviewSnapshot(Guid formId, Guid snapshotId, CancellationToken ct) =>
        Respond(await service.GetBranchReviewSnapshotAsync(formId, snapshotId, ct));

    [HttpPost("forms/{formId:guid}/branch-review-snapshots/{snapshotId:guid}/preview")]
    [ProducesResponseType<ApiSuccessEnvelope<AqBranchReviewSnapshotPreview>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    [ProducesResponseType<ProblemDetails>(StatusCodes.Status415UnsupportedMediaType, "application/problem+json")]
    public async Task<IActionResult> PreviewBranchReviewSnapshot(
        Guid formId, Guid snapshotId, AqPreviewBranchReviewSnapshotRequest request, CancellationToken ct) =>
        Respond(await service.PreviewBranchReviewSnapshotAsync(formId, snapshotId, request, ct));

    [HttpPut("forms/{formId:guid}/question-draft")]
    [ProducesResponseType<ApiSuccessEnvelope<AqQuestionDraft>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    [ProducesResponseType<ProblemDetails>(StatusCodes.Status415UnsupportedMediaType, "application/problem+json")]
    public async Task<IActionResult> ReplaceCommonQuestionDraft(
        Guid formId, AqReplaceQuestionDraftRequest request, CancellationToken ct) =>
        Respond(await service.ReplaceQuestionDraftAsync(formId, false, request, ct));

    [HttpPatch("forms/{formId:guid}/question-draft/questions")]
    [ProducesResponseType<ApiSuccessEnvelope<AqQuestionDraft>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    [ProducesResponseType<ProblemDetails>(StatusCodes.Status415UnsupportedMediaType, "application/problem+json")]
    public async Task<IActionResult> UpdateCommonDraftQuestion(
        Guid formId, AqUpdateDraftQuestionRequest request, CancellationToken ct) =>
        Respond(await service.UpdateDraftQuestionAsync(formId, false, request, ct));

    [HttpGet("forms/{formId:guid}/versions")]
    [ProducesResponseType<ApiSuccessEnvelope<AqManagementPage<AqVersionSummary>>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> CommonVersions(Guid formId, CancellationToken ct, string? cursor = null, int pageSize = 25) =>
        Respond(await service.ListCommonVersionsAsync(formId, cursor, pageSize, ct));

    [HttpGet("forms/{formId:guid}/versions/{versionId:guid}")]
    [ProducesResponseType<ApiSuccessEnvelope<AqVersionDetail>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> CommonVersion(Guid formId, Guid versionId, CancellationToken ct) =>
        Respond(await service.GetCommonVersionAsync(formId, versionId, ct));

    [HttpPost("forms/{formId:guid}/versions")]
    [ProducesResponseType<ApiSuccessEnvelope<AqVersionSummary>>(StatusCodes.Status201Created, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    [ProducesResponseType<ProblemDetails>(StatusCodes.Status415UnsupportedMediaType, "application/problem+json")]
    public async Task<IActionResult> PublishCommonVersion(Guid formId, AqPublishQuestionVersionRequest request, CancellationToken ct) =>
        Respond(await service.PublishCommonVersionAsync(formId, request, ct), StatusCodes.Status201Created);

    [HttpGet("forms/{formId:guid}/workspace-publication")]
    [ProducesResponseType<ApiSuccessEnvelope<AqWorkspaceSurveyPublication>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> WorkspaceSurveyPublication(Guid formId, CancellationToken ct) =>
        Respond(await service.GetWorkspacePublicationAsync(formId, ct));

    [HttpGet("forms/{formId:guid}/workspace-publication/header-review")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    [ProducesResponseType<ApiSuccessEnvelope<AqSurveyHeaderReview>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> ReviewWorkspaceHeader(Guid formId, Guid formVersionId, CancellationToken ct) =>
        Respond(await service.ReviewWorkspaceHeaderAsync(formId, formVersionId, ct));

    [HttpDelete("forms/{formId:guid}/workspace-publication/header")]
    [ProducesResponseType<ApiSuccessEnvelope<AqWorkspaceSurveyPublication>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> RevokeWorkspaceHeader(Guid formId, long expectedVersionNo, CancellationToken ct) =>
        Respond(await service.RevokeWorkspaceHeaderAsync(formId, expectedVersionNo, ct));

    [HttpGet("forms/{formId:guid}/workspace-publication/history")]
    [ProducesResponseType<ApiSuccessEnvelope<AqManagementPage<AqWorkspaceSurveyPublicationHistoryItem>>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> WorkspaceSurveyPublicationHistory(Guid formId, CancellationToken ct,
        string? cursor = null, int pageSize = 25) =>
        Respond(await service.ReadWorkspacePublicationHistoryAsync(formId, cursor, pageSize, ct));

    [HttpPut("forms/{formId:guid}/workspace-publication")]
    [ProducesResponseType<ApiSuccessEnvelope<AqWorkspaceSurveyPublication>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    [ProducesResponseType<ProblemDetails>(StatusCodes.Status415UnsupportedMediaType, "application/problem+json")]
    public async Task<IActionResult> PublishWorkspaceSurvey(Guid formId, AqWorkspaceSurveyPublishRequest request, CancellationToken ct) =>
        Respond(await service.PublishWorkspaceSurveyAsync(formId, request, ct));

    [HttpPatch("forms/{formId:guid}/workspace-publication/reception")]
    [ProducesResponseType<ApiSuccessEnvelope<AqWorkspaceSurveyPublication>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    [ProducesResponseType<ProblemDetails>(StatusCodes.Status415UnsupportedMediaType, "application/problem+json")]
    public async Task<IActionResult> SetWorkspaceSurveyReception(
        Guid formId, AqWorkspaceSurveyReceptionRequest request, CancellationToken ct) =>
        Respond(await service.SetWorkspaceSurveyReceptionAsync(formId, request, ct));

    [HttpGet("forms/{formId:guid}/workspace-publication/responses")]
    [ProducesResponseType<ApiSuccessEnvelope<FeedbackPage<AqWorkspaceSurveyResponse>>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> WorkspaceSurveyResponses(Guid formId, Guid versionId, CancellationToken ct,
        string? cursor = null, int pageSize = 25) =>
        Respond(await workspaceResults.ReadResponsesAsync(formId, versionId, cursor, pageSize, ct));

    [HttpGet("forms/{formId:guid}/workspace-publication/response-catalogue")]
    [ProducesResponseType<ApiSuccessEnvelope<AqWorkspaceResponseCatalogue>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> WorkspaceSurveyResponseCatalogue(Guid formId, CancellationToken ct,
        Guid? versionId = null, string? cursor = null, int pageSize = 25, string order = "newest",
        DateTimeOffset? submittedFrom = null, DateTimeOffset? submittedBefore = null,
        string? search = null, string? questionKey = null) =>
        Respond(await workspaceResults.ReadCatalogueAsync(formId,
            new(versionId, order, submittedFrom, submittedBefore, search, questionKey), cursor, pageSize, ct));

    [HttpGet("forms/{formId:guid}/workspace-publication/responses/{responseId:guid}")]
    [ProducesResponseType<ApiSuccessEnvelope<AqWorkspaceResponseDetail>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> WorkspaceSurveyResponseDetail(Guid formId, Guid responseId, CancellationToken ct) =>
        Respond(await workspaceResults.ReadDetailAsync(formId, responseId, ct));

    [HttpGet("forms/{formId:guid}/workspace-publication/summary")]
    [ProducesResponseType<ApiSuccessEnvelope<AqWorkspaceSurveySummary>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> WorkspaceSurveySummary(Guid formId, Guid versionId,
        DateTimeOffset? submittedFrom, DateTimeOffset? submittedBefore, CancellationToken ct, bool archivedHistory = false) =>
        Respond(await workspaceResults.ReadSummaryAsync(formId, versionId, submittedFrom, submittedBefore,
            durableExports is not null, ct, archivedHistory));

    [HttpGet("events/{eventId:guid}/survey-campaigns")]
    [ProducesResponseType<ApiSuccessEnvelope<AqManagementPage<AqCampaignSummary>>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> Campaigns(Guid eventId, CancellationToken ct, string? cursor = null, int pageSize = 25) =>
        Respond(await service.ListCampaignsAsync(eventId, cursor, pageSize, ct));

    [HttpPost("events/{eventId:guid}/survey-campaigns")]
    [ProducesResponseType<ApiSuccessEnvelope<AqCampaignSummary>>(StatusCodes.Status201Created, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    [ProducesResponseType<ProblemDetails>(StatusCodes.Status415UnsupportedMediaType, "application/problem+json")]
    public async Task<IActionResult> CreateCampaign(Guid eventId, AqCreateCampaignRequest request, CancellationToken ct) =>
        Respond(await service.CreateCampaignAsync(eventId, request, ct), StatusCodes.Status201Created);

    [HttpGet("survey-campaigns/{campaignId:guid}")]
    [ProducesResponseType<ApiSuccessEnvelope<AqCampaignSummary>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> Campaign(Guid campaignId, CancellationToken ct) =>
        Respond(await service.GetCampaignAsync(campaignId, ct));

    [HttpPatch("survey-campaigns/{campaignId:guid}")]
    [ProducesResponseType<ApiSuccessEnvelope<AqCampaignSummary>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    [ProducesResponseType<ProblemDetails>(StatusCodes.Status415UnsupportedMediaType, "application/problem+json")]
    public async Task<IActionResult> UpdateCampaign(Guid campaignId, AqUpdateCampaignRequest request, CancellationToken ct) =>
        Respond(await service.UpdateCampaignAsync(campaignId, request, ct));

    [HttpGet("survey-campaigns/{campaignId:guid}/targets")]
    [ProducesResponseType<ApiSuccessEnvelope<AqManagementPage<AqTargetSummary>>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> Targets(Guid campaignId, CancellationToken ct, string? cursor = null, int pageSize = 25) =>
        Respond(await service.ListTargetsAsync(campaignId, cursor, pageSize, ct));

    [HttpPost("survey-campaigns/{campaignId:guid}/common-version-rollout/preview")]
    [ProducesResponseType<ApiSuccessEnvelope<AqCommonVersionRolloutPreview>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    [ProducesResponseType<ProblemDetails>(StatusCodes.Status415UnsupportedMediaType, "application/problem+json")]
    public async Task<IActionResult> PreviewCommonVersionRollout(Guid campaignId, AqCommonVersionRolloutPreviewRequest request,
        CancellationToken ct) => Respond(await service.PreviewCommonVersionRolloutAsync(campaignId, request, ct));

    [HttpPost("survey-campaigns/{campaignId:guid}/common-version-rollout/confirm")]
    [ProducesResponseType<ApiSuccessEnvelope<AqCommonVersionRolloutResult>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    [ProducesResponseType<ProblemDetails>(StatusCodes.Status415UnsupportedMediaType, "application/problem+json")]
    public async Task<IActionResult> ConfirmCommonVersionRollout(Guid campaignId, AqCommonVersionRolloutConfirmRequest request,
        CancellationToken ct) => Respond(await service.ConfirmCommonVersionRolloutAsync(campaignId, request, ct));

    [HttpPost("survey-campaigns/{campaignId:guid}/targets")]
    [ProducesResponseType<ApiSuccessEnvelope<AqTargetSummary>>(StatusCodes.Status201Created, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    [ProducesResponseType<ProblemDetails>(StatusCodes.Status415UnsupportedMediaType, "application/problem+json")]
    public async Task<IActionResult> CreateTarget(Guid campaignId, AqCreateTargetRequest request, CancellationToken ct) =>
        Respond(await service.CreateTargetAsync(campaignId, request, ct), StatusCodes.Status201Created);

    [HttpGet("survey-targets/{targetId:guid}/branch-review-composition")]
    [ProducesResponseType<ApiSuccessEnvelope<AqBranchReviewCompositionBinding>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    public async Task<IActionResult> BranchReviewCompositionBinding(Guid targetId, CancellationToken ct) =>
        Respond(await service.GetBranchReviewCompositionBindingAsync(targetId, ct));

    [HttpPost("survey-targets/{targetId:guid}/branch-review-composition")]
    [ProducesResponseType<ApiSuccessEnvelope<AqBranchReviewCompositionPreview>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    [ProducesResponseType<ProblemDetails>(StatusCodes.Status415UnsupportedMediaType, "application/problem+json")]
    public async Task<IActionResult> PreviewBranchReviewComposition(
        Guid targetId, AqPreviewBranchReviewCompositionRequest request, CancellationToken ct) =>
        Respond(await service.PreviewBranchReviewCompositionAsync(targetId, request, ct));

    [HttpPost("survey-targets/{targetId:guid}/branch-publication")]
    [ProducesResponseType<ApiSuccessEnvelope<AqEventSurveyBranchPublication>>(StatusCodes.Status201Created, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    [ProducesResponseType<ProblemDetails>(StatusCodes.Status415UnsupportedMediaType, "application/problem+json")]
    public async Task<IActionResult> PublishEventSurveyBranch(
        Guid targetId, AqPublishEventSurveyBranchRequest request, CancellationToken ct) =>
        Respond(await service.PublishEventSurveyBranchAsync(targetId, request, ct), StatusCodes.Status201Created);

    [HttpGet("survey-targets/{targetId:guid}")]
    [ProducesResponseType<ApiSuccessEnvelope<AqTargetSummary>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> Target(Guid targetId, CancellationToken ct) =>
        Respond(await service.GetTargetAsync(targetId, ct));

    [HttpGet("survey-targets/{targetId:guid}/design-image-candidates/{fileObjectId:guid}/versions/{versionId:guid}")]
    [ProducesResponseType<Stream>(StatusCodes.Status200OK, "image/png", "image/jpeg")]
    public async Task<IActionResult> TargetDesignImageCandidate(Guid targetId, Guid fileObjectId, Guid versionId,
        CancellationToken ct) =>
        DesignImageCandidate(await service.ReadTargetDesignImageCandidateAsync(targetId, fileObjectId, versionId, ct));

    [HttpGet("survey-targets/{targetId:guid}/header-review")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    [ProducesResponseType<ApiSuccessEnvelope<AqSurveyHeaderReview>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> ReviewEventHeader(Guid targetId, long expectedVersionNo, CancellationToken ct) =>
        Respond(await service.ReviewEventHeaderAsync(targetId, expectedVersionNo, ct));

    [HttpPut("survey-targets/{targetId:guid}/header")]
    [ProducesResponseType<ApiSuccessEnvelope<AqEventHeaderPublication>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> PublishEventHeader(Guid targetId, AqPublishEventHeaderRequest request, CancellationToken ct) =>
        Respond(await service.PublishEventHeaderAsync(targetId, request, ct));

    [HttpDelete("survey-targets/{targetId:guid}/header")]
    [ProducesResponseType<ApiSuccessEnvelope<AqEventHeaderPublication>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> RevokeEventHeader(Guid targetId, long expectedVersionNo, CancellationToken ct) =>
        Respond(await service.RevokeEventHeaderAsync(targetId, expectedVersionNo, ct));

    private IActionResult DesignImageCandidate(Result<FileImageCandidate> result)
    {
        if (!result.IsSuccess)
            return Respond(result);

        Response.Headers.CacheControl = "no-store, private";
        Response.Headers["X-Content-Type-Options"] = "nosniff";
        return File(result.Value!.Content, result.Value.ContentType, "preview-image");
    }

    [HttpGet("survey-targets/{targetId:guid}/inherited-appearance")]
    [ProducesResponseType<ApiSuccessEnvelope<AqInheritedTargetAppearance>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    public async Task<IActionResult> InheritedTargetAppearance(Guid targetId, [FromQuery, BindRequired] long expectedVersionNo,
        CancellationToken ct) =>
        Respond(await service.ReadInheritedTargetAppearanceAsync(targetId, expectedVersionNo, ct));

    [HttpGet("survey-targets/{targetId:guid}/pinned-appearance")]
    [ProducesResponseType<ApiSuccessEnvelope<AqPinnedTargetAppearance>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    public async Task<IActionResult> PinnedTargetAppearance(Guid targetId, [FromQuery, BindRequired] long expectedVersionNo,
        CancellationToken ct)
    {
        Response.Headers.CacheControl = "no-store, private";
        return Respond(await service.ReadPinnedTargetAppearanceAsync(targetId, expectedVersionNo, ct));
    }

    [HttpPatch("survey-targets/{targetId:guid}")]
    [ProducesResponseType<ApiSuccessEnvelope<AqTargetSummary>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    [ProducesResponseType<ProblemDetails>(StatusCodes.Status415UnsupportedMediaType, "application/problem+json")]
    public async Task<IActionResult> UpdateTarget(Guid targetId, AqUpdateTargetRequest request, CancellationToken ct) =>
        Respond(await service.UpdateTargetAsync(targetId, request, ct));

    [HttpGet("survey-targets/{targetId:guid}/question-draft")]
    [ProducesResponseType<ApiSuccessEnvelope<AqQuestionDraft>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> TargetQuestionDraft(Guid targetId, CancellationToken ct) =>
        Respond(await service.GetQuestionDraftAsync(targetId, true, ct));

    [HttpPost("survey-targets/{targetId:guid}/question-draft/branch-preview")]
    [ProducesResponseType<ApiSuccessEnvelope<AqBranchPreview>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    [ProducesResponseType<ProblemDetails>(StatusCodes.Status415UnsupportedMediaType, "application/problem+json")]
    public async Task<IActionResult> PreviewTargetDraftBranches(Guid targetId, AqBranchPreviewRequest request, CancellationToken ct) =>
        Respond(await service.PreviewDraftBranchesAsync(targetId, true, request, ct));

    [HttpPut("survey-targets/{targetId:guid}/question-draft")]
    [ProducesResponseType<ApiSuccessEnvelope<AqQuestionDraft>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    [ProducesResponseType<ProblemDetails>(StatusCodes.Status415UnsupportedMediaType, "application/problem+json")]
    public async Task<IActionResult> ReplaceTargetQuestionDraft(
        Guid targetId, AqReplaceQuestionDraftRequest request, CancellationToken ct) =>
        Respond(await service.ReplaceQuestionDraftAsync(targetId, true, request, ct));

    [HttpPatch("survey-targets/{targetId:guid}/question-draft/questions")]
    [ProducesResponseType<ApiSuccessEnvelope<AqQuestionDraft>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    [ProducesResponseType<ProblemDetails>(StatusCodes.Status415UnsupportedMediaType, "application/problem+json")]
    public async Task<IActionResult> UpdateTargetDraftQuestion(
        Guid targetId, AqUpdateDraftQuestionRequest request, CancellationToken ct) =>
        Respond(await service.UpdateDraftQuestionAsync(targetId, true, request, ct));

    [HttpGet("survey-targets/{targetId:guid}/question-set-versions")]
    [ProducesResponseType<ApiSuccessEnvelope<AqManagementPage<AqVersionSummary>>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> TargetVersions(Guid targetId, CancellationToken ct, string? cursor = null, int pageSize = 25) =>
        Respond(await service.ListTargetVersionsAsync(targetId, cursor, pageSize, ct));

    [HttpGet("survey-targets/{targetId:guid}/question-set-versions/{versionId:guid}")]
    [ProducesResponseType<ApiSuccessEnvelope<AqVersionDetail>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> TargetVersion(Guid targetId, Guid versionId, CancellationToken ct) =>
        Respond(await service.GetTargetVersionAsync(targetId, versionId, ct));

    [HttpPost("survey-targets/{targetId:guid}/question-set-versions")]
    [ProducesResponseType<ApiSuccessEnvelope<AqVersionSummary>>(StatusCodes.Status201Created, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    [ProducesResponseType<ErrorResponse>(StatusCodes.Status413PayloadTooLarge, "application/json")]
    [ProducesResponseType<ProblemDetails>(StatusCodes.Status415UnsupportedMediaType, "application/problem+json")]
    public async Task<IActionResult> PublishTargetVersion(Guid targetId, AqPublishQuestionVersionRequest request, CancellationToken ct) =>
        Respond(await service.PublishTargetVersionAsync(targetId, request, ct), StatusCodes.Status201Created);

    private IActionResult Respond<T>(Result<T> result, int successStatus = StatusCodes.Status200OK)
    {
        if (result.IsSuccess)
            return StatusCode(successStatus, ApiEnvelope.Success(HttpContext, result.Value));

        var error = result.ErrorDetail;
        var status = error?.Code switch
        {
            "AuthenticationRequired" => StatusCodes.Status401Unauthorized,
            "CapabilityDenied" or "RestrictedFieldDenied" => StatusCodes.Status403Forbidden,
            "NotFound" => StatusCodes.Status404NotFound,
            "RowVersionConflict" or "InvalidStateTransition" or "ConcurrentModification" or
                "DefaultTemplateUnavailable" or "DefaultTemplateRequired" => StatusCodes.Status409Conflict,
            _ => StatusCodes.Status400BadRequest
        };
        return StatusCode(status, ApiEnvelope.Error(HttpContext, status,
            error?.Code ?? "ValidationFailed", error?.Message ?? "Invalid survey management request.", error?.Target));
    }
}
