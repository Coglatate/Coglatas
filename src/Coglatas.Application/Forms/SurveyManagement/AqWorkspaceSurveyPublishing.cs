using Coglatas.Application.Common;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;

namespace Coglatas.Application.Forms.SurveyManagement;

public sealed record AqWorkspaceSurveyPublication(Guid? FormVersionId, long VersionNo, bool ReceptionOpen);
public sealed record AqWorkspaceSurveyPublishRequest(Guid FormVersionId, long? ExpectedVersionNo);
public sealed record AqWorkspaceSurveyReceptionRequest(bool? ReceptionOpen, long ExpectedVersionNo);

public sealed partial class AqSurveyManagementService
{
    public async Task<Result<AqWorkspaceSurveyPublication>> GetWorkspacePublicationAsync(Guid formId, CancellationToken token)
    {
        var owner = await RequireWorkspacePublicationAuthorityAsync(formId, token);
        if (!owner.IsSuccess)
            return Failure<AqWorkspaceSurveyPublication>(owner.ErrorDetail!);

        var publication = await FindWorkspacePublicationAsync(formId, token);
        return Success(publication is null ? new AqWorkspaceSurveyPublication(null, 0, false) : ToWorkspacePublication(publication));
    }

    public Task<Result<AqWorkspaceSurveyPublication>> PublishWorkspaceSurveyAsync(
        Guid formId, AqWorkspaceSurveyPublishRequest request, CancellationToken cancellationToken) =>
        store.WriteAsync(async token =>
        {
            var owner = await RequireWorkspacePublicationAuthorityAsync(formId, token);
            if (!owner.IsSuccess)
                return Failure<AqWorkspaceSurveyPublication>(owner.ErrorDetail!);

            if (request.FormVersionId == Guid.Empty || request.ExpectedVersionNo is not { } expectedVersionNo || expectedVersionNo < 0)
                return Invalid<AqWorkspaceSurveyPublication>("Supply a reviewed question version and a valid publication revision.");

            var publication = await FindWorkspacePublicationAsync(formId, token);
            if (expectedVersionNo != (publication?.VersionNo ?? 0))
                return Failure<AqWorkspaceSurveyPublication>(new("RowVersionConflict", "Reload the current publication before updating it."));

            var version = await store.FindAsync<FormVersion>(
                item => item.Id == request.FormVersionId && item.FormDefinitionId == formId, token);
            if (version is null)
                return NotFound<AqWorkspaceSurveyPublication>();

            var (workspace, form) = owner.Value;
            if (publication is null)
            {
                publication = WorkspaceSurveyPublication.Publish(workspace, form, version);
                store.Add(publication);
            }
            else
            {
                publication.SelectVersion(expectedVersionNo, form, version);
            }

            await AuditAsync(currentUser.UserId!.Value, "aq.workspace-survey.publish", formId, token,
                new Dictionary<string, object?> { ["formVersionId"] = version.Id, ["versionNo"] = publication.VersionNo });
            return Success(ToWorkspacePublication(publication));
        }, cancellationToken);

    public Task<Result<AqWorkspaceSurveyPublication>> SetWorkspaceSurveyReceptionAsync(
        Guid formId, AqWorkspaceSurveyReceptionRequest request, CancellationToken cancellationToken) =>
        store.WriteAsync(async token =>
        {
            var owner = await RequireWorkspacePublicationAuthorityAsync(formId, token);
            if (!owner.IsSuccess)
                return Failure<AqWorkspaceSurveyPublication>(owner.ErrorDetail!);
            if (request.ReceptionOpen is not { } receptionOpen)
                return Invalid<AqWorkspaceSurveyPublication>("Supply the desired reception state.");

            var publication = await FindWorkspacePublicationAsync(formId, token);
            if (publication is null)
                return NotFound<AqWorkspaceSurveyPublication>();

            var stale = CheckVersion<AqWorkspaceSurveyPublication>(publication.VersionNo, request.ExpectedVersionNo);
            if (stale is not null)
                return stale;

            publication.SetReception(request.ExpectedVersionNo, receptionOpen);
            await AuditAsync(currentUser.UserId!.Value, "aq.workspace-survey.reception", formId, token,
                new Dictionary<string, object?> { ["receptionOpen"] = receptionOpen, ["versionNo"] = publication.VersionNo });
            return Success(ToWorkspacePublication(publication));
        }, cancellationToken);

    private Task<WorkspaceSurveyPublication?> FindWorkspacePublicationAsync(Guid formId, CancellationToken token) =>
        store.FindAsync<WorkspaceSurveyPublication>(item => item.FormDefinitionId == formId, token);

    private async Task<Result<(Workspace Workspace, FormDefinition Form)>> RequireWorkspacePublicationAuthorityAsync(
        Guid formId, CancellationToken token)
    {
        var result = await RequireFormAsync(formId, token);
        if (!result.IsSuccess)
            return Failure<(Workspace, FormDefinition)>(result.ErrorDetail!);

        var form = result.Value!;
        if (form.WorkspaceId is not { } workspaceId || form.Status == FormStatus.Archived ||
            !await HasAsync(currentUser.UserId!.Value, workspaceId, Manage, token))
        {
            return NotFound<(Workspace, FormDefinition)>();
        }

        var workspace = await store.FindAsync<Workspace>(item =>
            item.Id == workspaceId && item.DeletedAt == null && item.Status == WorkspaceStatus.Active, token);
        return workspace is null ? NotFound<(Workspace, FormDefinition)>() : Success((workspace, form));
    }

    private static AqWorkspaceSurveyPublication ToWorkspacePublication(WorkspaceSurveyPublication publication) =>
        new(publication.FormVersionId, publication.VersionNo, publication.IsReceptionOpen);
}
