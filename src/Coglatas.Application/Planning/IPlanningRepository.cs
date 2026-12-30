using Coglatas.Application.Planning;

// Keep the existing CLR namespace for consumers of the relocated contract.
// ReSharper disable once CheckNamespace
namespace Coglatas.Application.Common.Interfaces;

public interface IPlanningRepository
{
    Task<GanttSnapshotReadResult> GetGanttAsync(
        Guid projectId,
        Guid actorUserId,
        bool canManageProject,
        bool canContributeToOwnedTasks,
        string workspaceTimeZone,
        int maximumItems,
        CancellationToken cancellationToken = default);

    Task<ProjectDashboardResponse?> GetDashboardAsync(Guid projectId, DateOnly today, CancellationToken cancellationToken = default);

    Task<MyTasksProjectionPage> ListMyTasksAsync(Guid userId, MyTasksQuery query, DateTimeOffset now, CancellationToken cancellationToken = default);

    Task<MyTasksCountsResponse> GetMyTaskCountsAsync(Guid userId, MyTasksQuery query, DateTimeOffset now, CancellationToken cancellationToken = default);

    Task<bool> CanViewMyTasksProjectAsync(Guid userId, Guid projectId, CancellationToken cancellationToken = default);

    Task<IReadOnlyList<Guid>> ListAccessibleWorkspaceIdsAsync(Guid userId, CancellationToken cancellationToken = default);

    Task<ProjectWorkloadResponse?> GetWorkloadAsync(Guid projectId, DateOnly today, CancellationToken cancellationToken = default);
}
