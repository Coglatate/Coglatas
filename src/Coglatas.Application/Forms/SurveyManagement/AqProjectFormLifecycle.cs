using Coglatas.Application.Common;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;

namespace Coglatas.Application.Forms.SurveyManagement;

public sealed record AqChangeProjectFormLifecycleRequest(string State, string ExpectedRevision);

public sealed partial class AqSurveyManagementService
{
    public Task<Result<bool>> ChangeProjectFormLifecycleAsync(Guid eventId, Guid formId,
        AqChangeProjectFormLifecycleRequest request, CancellationToken cancellationToken) =>
        store.WriteAsync(async token =>
        {
            var eventAuthority = await RequireEventAsync(eventId, Manage, token, includeArchived: request.State == "active");
            if (!eventAuthority.IsSuccess)
                return Failure<bool>(eventAuthority.ErrorDetail!);
            var scope = eventAuthority.Value!;
            if (scope.Event.IsDeleted)
                return NotFound<bool>();

            var authority = await RequireFormHistoryAsync(formId, token);
            if (!authority.IsSuccess)
                return Failure<bool>(authority.ErrorDetail!);
            var form = authority.Value!;
            if (form.ProjectId != scope.Project.Id && (form.GroupId is null || form.GroupId != scope.Project.GroupId))
                return NotFound<bool>();
            return await ApplyScopedFormLifecycleAsync(form, scope.Actor, scope.Project.WorkspaceId,
                scope.Project.Status, request, token);
        }, cancellationToken);

    private async Task<Result<bool>> ApplyScopedFormLifecycleAsync(FormDefinition form, Guid actor, Guid workspaceId,
        ProjectStatus? projectStatus, AqChangeProjectFormLifecycleRequest request, CancellationToken token)
    {
        if (request.State is not ("archived" or "active") || request.ExpectedRevision is not { Length: > 0 and <= 80 })
            return Invalid<bool>("Select a form lifecycle action and supply the reviewed revision.");

        var archive = request.State == "archived";
        if (FormLifecycleRevision(form) != request.ExpectedRevision ||
            form.Status != (archive ? FormStatus.Draft : FormStatus.Archived))
            return Conflict<bool>("Reload the form catalogue before changing the lifecycle.");
        if (!archive && projectStatus is ProjectStatus.Completed or ProjectStatus.Suspended
            or ProjectStatus.Archived or ProjectStatus.Deleted)
            return Conflict<bool>("The Project is unavailable for Survey restoration.");

        if (!archive && form.GroupId is { } groupId && !await store.AnyAsync<Group>(
                group => group.Id == groupId && group.DeletedAt == null && group.Status == GroupStatus.Active, token))
            return Conflict<bool>("The Group is unavailable for Survey restoration.");

        await store.CloseFormCampaignDistributionAsync(form.Id, clock.UtcNow, token);
        form.SetEventSurveyArchived(archive);
        await AuditAsync(actor, archive ? "aq.form.archive" : "aq.form.restore", form.Id, token);
        await StageSurveyCatalogueInvalidationAsync(workspaceId, token);
        return Success(true);
    }
}
