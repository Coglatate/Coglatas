using System.Text.Json;
using Coglatas.Application.Realtime;

namespace Coglatas.Application.Forms.SurveyManagement;

public sealed partial class AqSurveyManagementService
{
    public Task<bool> CanReceiveSurveyCatalogueInvalidationAsync(Guid tenantId, Guid actor, Guid workspaceId,
        CancellationToken token) => currentTenant.TenantId == tenantId
        ? HasAsync(actor, workspaceId, Manage, token)
        : Task.FromResult(false);

    private async Task StageSurveyCatalogueInvalidationAsync(Guid workspaceId, CancellationToken token)
    {
        var envelope = new DurableEventEnvelope(Guid.NewGuid(), RealtimeEventCatalog.SurveyCatalogueInvalidated,
            RealtimeEventCatalog.PayloadSchemaVersion1, clock.UtcNow, currentTenant.TenantId, "Workspace",
            workspaceId, null, RealtimeActor.System(), null, null, JsonSerializer.SerializeToElement(new { }));
        var result = await outbox.EnqueueAsync(envelope, [new(RealtimeSubscriptionType.Workspace, workspaceId)], token);
        if (!result.IsSuccess)
            throw new RequiredOutboxStagingException();
    }
}
