using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Events;
using Coglatas.Application.Tenancy;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;

namespace Coglatas.Application.Forms.SurveyManagement;

/// <summary>Resolves the current Event, project and capability for an explicit actor.</summary>
public sealed class AqManagedEventAuthorization(
    IAqSurveyManagementStore store,
    ICurrentTenant currentTenant,
    IEventAuthorizationService events,
    ICapabilityGrantEvaluator capabilities)
{
    public const string ManageCapability = "survey.manage";

    public async Task<(ActivityEvent Event, Project Project)?> ReadAsync(
        Guid eventId, Guid actor, string capability, CancellationToken cancellationToken, bool includeArchived = false)
    {
        if (actor == Guid.Empty || currentTenant is not { IsAvailable: true, IsPlatformScope: false })
            return null;

        var activity = await store.FindAsync<ActivityEvent>(row => row.Id == eventId &&
            (row.Status == EventStatus.Archived ? includeArchived : row.DeletedAt == null), cancellationToken);
        if (activity is not { ProjectId: { } projectId, WorkspaceId: null, GroupId: null } ||
            activity.TenantId != currentTenant.TenantId)
            return null;

        var project = await store.FindAsync<Project>(row => row.Id == projectId && row.DeletedAt == null, cancellationToken);
        if (project is null || project.TenantId != activity.TenantId ||
            !await events.CanViewEvent(actor, activity, cancellationToken) ||
            !await events.CanAccessScope(actor, activity, cancellationToken) ||
            !await capabilities.HasActiveGrantAsync(actor, currentTenant.TenantId, capability,
                CapabilityScopeType.Workspace, project.WorkspaceId, cancellationToken))
            return null;

        return (activity, project);
    }
}
