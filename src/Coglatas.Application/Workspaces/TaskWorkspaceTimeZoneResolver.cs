using Coglatas.Application.Workspaces;

// Preserve the CLR contract used by task, planning and notification consumers.
// ReSharper disable once CheckNamespace
namespace Coglatas.Application.Projects;

public interface ITaskWorkspaceTimeZoneResolver
{
    Task<TimeZoneInfo> ResolveAsync(Guid tenantId, Guid workspaceId, CancellationToken cancellationToken = default);
}

/// <summary>
/// Resolves the workspace-local planning timezone, using the owning tenant's
/// setting only when the Workspace candidate is absent or invalid.
/// </summary>
public sealed class TaskWorkspaceTimeZoneResolver(
    Common.Interfaces.IWorkspaceRepository workspaces,
    Common.Interfaces.ITenantPlanRepository tenantPlans) : ITaskWorkspaceTimeZoneResolver
{
    public Task<TimeZoneInfo> ResolveAsync(Guid tenantId, Guid workspaceId, CancellationToken cancellationToken = default) =>
        WorkspaceTimeZone.ResolveAsync(workspaces, tenantPlans, tenantId, workspaceId, cancellationToken);
}
