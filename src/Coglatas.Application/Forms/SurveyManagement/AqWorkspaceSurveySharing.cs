using System.Text.Json.Serialization;
using Coglatas.Application.Common;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;

namespace Coglatas.Application.Forms.SurveyManagement;

public sealed record AqWorkspaceSurveySharing(Guid FormId, bool OwnerOnly, long Revision);
public sealed record AqChangeWorkspaceSurveySharingRequest(
    [property: JsonRequired] bool OwnerOnly,
    [property: JsonRequired] long ExpectedRevision);

public sealed partial class AqSurveyManagementService
{
    public async Task<Result<AqWorkspaceSurveySharing>> ReadWorkspaceSurveySharingAsync(Guid formId, CancellationToken token)
    {
        var owned = await RequireWorkspaceSharingOwnerAsync(formId, token);
        return owned.IsSuccess
            ? Success(new AqWorkspaceSurveySharing(owned.Value!.Id, owned.Value.WorkspaceOwnerOnlySharing, owned.Value.WorkspaceSharingRevision))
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
            if (form.WorkspaceOwnerOnlySharing != request.OwnerOnly)
            {
                form.ChangeWorkspaceSurveySharing(currentUser.UserId!.Value, request.ExpectedRevision, request.OwnerOnly);
                await AuditAsync(currentUser.UserId.Value, "aq.form.sharing.change", formId, token);
                await StageSurveyCatalogueInvalidationAsync(form.WorkspaceId!.Value, token);
                await StageWorkspaceDraftInvalidationAsync(formId, form.WorkspaceId.Value, token);
            }
            return Success(new AqWorkspaceSurveySharing(form.Id, form.WorkspaceOwnerOnlySharing, form.WorkspaceSharingRevision));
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

    // This predicate is an additional restriction, never an authority grant.
    // A privileged role does not bypass the creator's private sharing choice.
    internal Task<bool> AllowsWorkspaceSurveyManagedAccessAsync(Guid actor, Guid workspaceId, Guid formId,
        CancellationToken token) =>
        store.AnyAsync<FormDefinition>(row => row.Id == formId && row.TenantId == currentTenant.TenantId &&
            row.WorkspaceId == workspaceId && row.GroupId == null && row.ProjectId == null &&
            row.Purpose == FormPurpose.Survey && row.DeletedAt == null &&
            (!row.WorkspaceOwnerOnlySharing || row.CreatedByUserId == actor), token);
}
