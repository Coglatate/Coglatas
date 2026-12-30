using Coglatas.Application.Common.Interfaces;

namespace Coglatas.Application.Workspaces;

/// <summary>Resolves an optional Workspace override within its Tenant, then the Tenant default, then UTC.</summary>
internal static class WorkspaceTimeZone
{
    internal static async Task<TimeZoneInfo> ResolveAsync(
        IWorkspaceRepository workspaces,
        ITenantPlanRepository tenantPlans,
        Guid tenantId,
        Guid? workspaceId,
        CancellationToken cancellationToken)
    {
        if (workspaceId.HasValue)
        {
            var workspace = await workspaces.GetByIdAsync(workspaceId.Value, cancellationToken);
            if (workspace?.TenantId == tenantId && TryResolve(workspace.TimeZone) is { } zone)
                return zone;
        }

        var settings = await tenantPlans.GetTenantSettingsAsync(tenantId, cancellationToken);
        return TryResolve(settings?.TimeZone) ?? TimeZoneInfo.Utc;
    }

    private static TimeZoneInfo? TryResolve(string? zoneId)
    {
        if (string.IsNullOrWhiteSpace(zoneId))
            return null;

        try { return TimeZoneInfo.FindSystemTimeZoneById(zoneId.Trim()); }
        catch (TimeZoneNotFoundException) { return null; }
        catch (InvalidTimeZoneException) { return null; }
    }
}
