using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Events;
using Coglatas.Application.Projects;
using Coglatas.Application.Workspaces;
using Coglatas.Application.Tenancy;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;

namespace Coglatas.Application.Forms.SurveyManagement;

/// <summary>Resolves the current Event, project and capability for an explicit actor.</summary>
public sealed class AqManagedEventAuthorization(
    IAqSurveyManagementStore store,
    ICurrentTenant currentTenant,
    IEventAuthorizationService events,
    ICapabilityGrantEvaluator capabilities,
    IProjectAuthorizationService projects,
    IWorkspaceAuthorizationService workspaces)
{
    public const string ManageCapability = "survey.manage";

    internal Task<bool> CanManageLifecycleAsync(Guid actor, ActivityEvent activity, CancellationToken token) =>
        events.CanManageEvent(actor, activity, token);

    // Advisory projection for the signed-in event creation UI. The existing
    // event command and each AQ operation still authorize independently.
    public async Task<bool> CanCreateProjectEventAsync(Guid actor, Guid workspaceId, Guid projectId,
        CancellationToken token)
    {
        if (actor == Guid.Empty || workspaceId == Guid.Empty || projectId == Guid.Empty ||
            currentTenant is not { IsAvailable: true, IsPlatformScope: false })
            return false;

        var project = await store.FindAsync<Project>(row => row.Id == projectId &&
            row.WorkspaceId == workspaceId && row.DeletedAt == null, token);
        return project is not null && project.TenantId == currentTenant.TenantId &&
            project.Status is not (ProjectStatus.Archived or ProjectStatus.Deleted) &&
            await projects.CanViewProject(actor, projectId, token) &&
            await workspaces.CanContributeWorkspace(actor, workspaceId, token) &&
            await events.CanCreateEvent(actor, null, null, projectId, token) &&
            await capabilities.HasActiveGrantAsync(actor, currentTenant.TenantId, ManageCapability,
                CapabilityScopeType.Workspace, workspaceId, token);
    }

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
