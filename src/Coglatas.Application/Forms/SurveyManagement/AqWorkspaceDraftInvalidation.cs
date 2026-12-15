using System.Text.Json;
using Coglatas.Application.Realtime;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;

namespace Coglatas.Application.Forms.SurveyManagement;

public sealed partial class AqSurveyManagementService
{
    public async Task<bool> CanReceiveDraftInvalidationAsync(Guid tenantId, Guid userId, Guid workspaceId,
        Guid formId, CancellationToken token)
    {
        if (currentTenant.TenantId != tenantId)
            return false;
        var (teacher, administrator) = await ReadWorkspaceSharingAudienceAsync(userId, workspaceId, token);
        if (!await store.AnyAsync<FormDefinition>(form =>
                form.Id == formId && form.WorkspaceId == workspaceId && form.Purpose == FormPurpose.Survey &&
                form.DeletedAt == null &&
                (form.CreatedByUserId == userId || (!form.WorkspaceTeachersExcluded && !form.WorkspaceAdministratorsExcluded) ||
                    (teacher && !form.WorkspaceTeachersExcluded) || (administrator && !form.WorkspaceAdministratorsExcluded)), token))
            return false;

        return await forms.CanCreateForm(userId, workspaceId, null, null, token)
            && await HasAsync(userId, workspaceId, EditQuestions, token);
    }

    private async Task InvalidateWorkspaceDraftAsync(Guid formId, bool forTarget, CancellationToken token)
    {
        if (forTarget || await store.FindAsync<FormDefinition>(form => form.Id == formId &&
                form.Purpose == FormPurpose.Survey && form.DeletedAt == null &&
                form.Status != FormStatus.Archived, token) is not { WorkspaceId: { } workspaceId })
            return;

        await StageWorkspaceDraftInvalidationAsync(formId, workspaceId, token);
    }

    private async Task StageWorkspaceDraftInvalidationAsync(Guid formId, Guid workspaceId, CancellationToken token)
    {
        var envelope = new DurableEventEnvelope(Guid.NewGuid(), RealtimeEventCatalog.WorkspaceDraftInvalidated,
            RealtimeEventCatalog.PayloadSchemaVersion1, clock.UtcNow, currentTenant.TenantId, "Form",
            formId, null, RealtimeActor.System(), null, null, JsonSerializer.SerializeToElement(new { }));
        var result = await outbox.EnqueueAsync(envelope, [new(RealtimeSubscriptionType.Workspace, workspaceId)], token);
        if (!result.IsSuccess)
            throw new RequiredOutboxStagingException();
    }
}
