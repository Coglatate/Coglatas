using System.Text.Json.Serialization;
using Coglatas.Application.Common;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;

namespace Coglatas.Application.Forms.SurveyManagement;

public sealed record AqWorkspaceSurveySharing(Guid FormId, bool ShareWithTeachers, bool ShareWithAdministrators, long Revision);
public sealed record AqChangeWorkspaceSurveySharingRequest(
    [property: JsonRequired] bool ShareWithTeachers,
    [property: JsonRequired] bool ShareWithAdministrators,
    [property: JsonRequired] long ExpectedRevision);

public sealed partial class AqSurveyManagementService
{
    public async Task<Result<AqWorkspaceSurveySharing>> ReadWorkspaceSurveySharingAsync(Guid formId, CancellationToken token)
    {
        var owned = await RequireWorkspaceSharingOwnerAsync(formId, token);
        return owned.IsSuccess
            ? Success(ToWorkspaceSurveySharing(owned.Value!))
            : Failure<AqWorkspaceSurveySharing>(owned.ErrorDetail!);
    }

    public Task<Result<AqWorkspaceSurveySharing>> ChangeWorkspaceSurveySharingAsync(Guid formId,
        AqChangeWorkspaceSurveySharingRequest request, CancellationToken cancellationToken) =>
        store.WriteAsync(async token =>
        {
            var owned = await RequireWorkspaceSharingOwnerAsync(formId, token);
            if (!owned.IsSuccess)
                return Failure<AqWorkspaceSurveySharing>(owned.ErrorDetail!);
            var form = owned.Value!;
            if (form.WorkspaceSharingRevision != request.ExpectedRevision)
                return Conflict<AqWorkspaceSurveySharing>("Reload the current sharing settings.");
            if (form.WorkspaceTeachersExcluded == request.ShareWithTeachers ||
                form.WorkspaceAdministratorsExcluded == request.ShareWithAdministrators)
            {
                var presentations = await store.ReadLinkedPresentationIdsAsync(formId, token);
                var readers = await CaptureFeedbackAccessAsync(presentations, token);
                form.ChangeWorkspaceSurveySharing(new(currentUser.UserId!.Value, request.ExpectedRevision,
                    request.ShareWithTeachers, request.ShareWithAdministrators));
                await AuditAsync(currentUser.UserId.Value, "aq.form.sharing.change", formId, token);
                await StageSurveyCatalogueInvalidationAsync(form.WorkspaceId!.Value, token);
                await StageWorkspaceDraftInvalidationAsync(formId, form.WorkspaceId.Value, token);
                await PublishFeedbackAccessChangesAsync(presentations, readers, token);
            }
            return Success(ToWorkspaceSurveySharing(form));
        }, cancellationToken);

    private async Task<Result<FormDefinition>> RequireWorkspaceSharingOwnerAsync(Guid formId, CancellationToken token)
    {
        if (!currentUser.IsAuthenticated || currentUser.UserId is not { } actor)
            return Failure<FormDefinition>(new("AuthenticationRequired", "Sign in to continue."));
        var form = await store.FindAsync<FormDefinition>(row => row.Id == formId &&
            row.TenantId == currentTenant.TenantId && row.CreatedByUserId == actor &&
            row.WorkspaceId != null && row.GroupId == null && row.ProjectId == null &&
            row.Purpose == FormPurpose.Survey && row.DeletedAt == null && row.Status != FormStatus.Archived, token);
        return form is not null && await HasOwnFormAuthoringAsync(actor, form, token)
            ? Success(form) : NotFound<FormDefinition>();
    }

    private static AqWorkspaceSurveySharing ToWorkspaceSurveySharing(FormDefinition form) =>
        new(form.Id, !form.WorkspaceTeachersExcluded, !form.WorkspaceAdministratorsExcluded, form.WorkspaceSharingRevision);

    private Task<(bool Teacher, bool Administrator)> ReadWorkspaceSharingAudienceAsync(
        Guid actor, Guid workspaceId, CancellationToken token) =>
        privacy.ReadAudienceAsync(actor, workspaceId, token);

    // This is an additional restriction, never an authority grant.
    // The legacy fully shared state retains the original capability checks.
    internal Task<bool> AllowsWorkspaceSurveyManagedAccessAsync(Guid actor, Guid workspaceId, Guid formId,
        CancellationToken token) => privacy.AllowsFormAsync(actor, workspaceId, formId, token);
}
