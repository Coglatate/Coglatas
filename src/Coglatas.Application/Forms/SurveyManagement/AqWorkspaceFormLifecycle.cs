using System.Globalization;
using Coglatas.Application.Common;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;

namespace Coglatas.Application.Forms.SurveyManagement;

public sealed record AqChangeWorkspaceFormLifecycleRequest(string State, string ExpectedRevision);

public sealed partial class AqSurveyManagementService
{
    public Task<Result<bool>> ChangeWorkspaceFormLifecycleAsync(Guid workspaceId, Guid formId,
        AqChangeWorkspaceFormLifecycleRequest request, CancellationToken cancellationToken) =>
        store.WriteAsync(async token =>
        {
            var authority = await RequireFormHistoryAsync(formId, token);
            if (!authority.IsSuccess)
                return Failure<bool>(authority.ErrorDetail!);
            var form = authority.Value!;
            if (form.WorkspaceId != workspaceId)
                return NotFound<bool>();
            if (request.State is not ("archived" or "active") || request.ExpectedRevision is not { Length: > 0 and <= 80 })
                return Invalid<bool>("Select a form lifecycle action and supply the reviewed revision.");

            var archive = request.State == "archived";
            if (!string.Equals(WorkspaceFormLifecycleRevision(form), request.ExpectedRevision, StringComparison.Ordinal) ||
                form.Status != (archive ? FormStatus.Draft : FormStatus.Archived))
                return Conflict<bool>("Reload the form catalogue before changing the lifecycle.");

            // Event campaigns have an independent reception and publication lifecycle.
            if (await store.AnyAsync<SurveyCampaign>(campaign => campaign.FormDefinitionId == formId, token))
                return Conflict<bool>("An Event campaign uses this survey. Manage its lifecycle from the Event.");

            var publication = await FindWorkspacePublicationAsync(formId, token);
            if (publication is { IsReceptionOpen: true })
                publication.SetReception(publication.VersionNo, false);

            form.SetWorkspaceSurveyArchived(archive);
            await AuditAsync(currentUser.UserId!.Value, archive ? "aq.form.archive" : "aq.form.restore", formId, token);
            await StageWorkspaceDraftInvalidationAsync(formId, workspaceId, token);
            return Success(true);
        }, cancellationToken);

    private static string WorkspaceFormLifecycleRevision(FormDefinition form) =>
        string.Create(CultureInfo.InvariantCulture, $"{form.VersionNo}:{(int)form.Status}:{(form.UpdatedAt ?? form.CreatedAt).UtcTicks}");
}
