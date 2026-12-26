using Coglatas.Application.Forms.SurveyManagement;
using Coglatas.Web.Models;
using Microsoft.AspNetCore.Mvc;

namespace Coglatas.Web.Controllers;

public sealed partial class AqSurveyManagementController
{
    [HttpGet("forms/survey-template-defaults/{scopeType}/{scopeId:guid}")]
    [ProducesResponseType<ApiSuccessEnvelope<AqDefaultTemplateSettings>>(StatusCodes.Status200OK, "application/json")]
    public async Task<IActionResult> GetDefaultSurveyTemplate(string scopeType, Guid scopeId, CancellationToken ct) =>
        Respond(await service.GetDefaultTemplateSettingsAsync(new(scopeType, scopeId), ct));

    [HttpPut("forms/survey-template-defaults/{scopeType}/{scopeId:guid}")]
    [ProducesResponseType<ApiSuccessEnvelope<AqDefaultTemplateSettings>>(StatusCodes.Status200OK, "application/json")]
    [ProducesResponseType<ApiErrorEnvelope>(StatusCodes.Status409Conflict, "application/json")]
    public async Task<IActionResult> PutDefaultSurveyTemplate(string scopeType, Guid scopeId,
        AqDefaultTemplateUpdateRequest request, CancellationToken ct) =>
        Respond(await service.UpdateDefaultTemplateSettingsAsync(new(scopeType, scopeId), request, ct));
}
