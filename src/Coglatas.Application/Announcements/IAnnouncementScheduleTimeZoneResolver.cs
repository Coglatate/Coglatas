using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Workspaces;

namespace Coglatas.Application.Announcements;

/// <summary>
/// Resolves the organizational timezone fixed by the selected announcement
/// audience: Workspace, then Tenant, then UTC. The returned IANA identifier is
/// displayed before confirmation and is resolved again when scheduling.
/// </summary>
public interface IAnnouncementScheduleTimeZoneResolver
{
    Task<TimeZoneInfo> ResolveAsync(
        Guid tenantId,
        Guid? workspaceId,
        CancellationToken cancellationToken = default);
}

public sealed class AnnouncementScheduleTimeZoneResolver(
    IWorkspaceRepository workspaces,
    ITenantPlanRepository tenantPlans) : IAnnouncementScheduleTimeZoneResolver
{
    public Task<TimeZoneInfo> ResolveAsync(
        Guid tenantId,
        Guid? workspaceId,
        CancellationToken cancellationToken = default) =>
        WorkspaceTimeZone.ResolveAsync(workspaces, tenantPlans, tenantId, workspaceId, cancellationToken);
}
