using System.Globalization;
using Coglatas.Application.Common;
using Coglatas.Domain.Enums;

namespace Coglatas.Application.Forms.SurveyManagement;

public sealed record AqEventCapacityCounters(bool IsTarget, long ScopeCount, long UnreconciledCount,
    long ExhaustedCount, decimal AcceptedCount);

public sealed record AqCapacityHealth(long ScopeCount, long UnreconciledCount, long ExhaustedCount);

public sealed record AqEventCapacityHealth(bool Archived, string? CumulativeAcceptedCount, bool? CapacityTotalsAgree,
    AqCapacityHealth Campaigns, AqCapacityHealth Targets);

public sealed partial class AqSurveyManagementService
{
    public async Task<Result<AqEventCapacityHealth>> ReadEventCapacityHealthAsync(Guid eventId, CancellationToken token)
    {
        var scope = await RequireEventAsync(eventId, Manage, token, includeArchived: true);
        if (!scope.IsSuccess)
            return Failure<AqEventCapacityHealth>(scope.ErrorDetail!);

        var counters = await store.ReadEventCapacityAsync(eventId, token);
        var current = await RequireEventAsync(eventId, Manage, token, includeArchived: true);
        if (!current.IsSuccess)
            return Failure<AqEventCapacityHealth>(current.ErrorDetail!);
        if (scope.Value!.Project.Id != current.Value!.Project.Id ||
            scope.Value.Project.WorkspaceId != current.Value.Project.WorkspaceId)
            return NotFound<AqEventCapacityHealth>();

        var campaigns = counters.SingleOrDefault(row => !row.IsTarget);
        var targets = counters.SingleOrDefault(row => row.IsTarget);
        // A campaign count already accounts for its targets. Summing both would double count responses.
        var campaignAccepted = campaigns?.AcceptedCount ?? 0;
        var accepted = campaigns is { UnreconciledCount: > 0 }
            ? null : campaignAccepted.ToString(CultureInfo.InvariantCulture);
        bool? totalsAgree = accepted is null || targets is { UnreconciledCount: > 0 }
            ? null : campaignAccepted == (targets?.AcceptedCount ?? 0);
        return Success(new AqEventCapacityHealth(current.Value.Event.Status == EventStatus.Archived,
            accepted, totalsAgree, ToHealth(campaigns), ToHealth(targets)));
    }

    private static AqCapacityHealth ToHealth(AqEventCapacityCounters? counters) => counters is null
        ? new(0, 0, 0) : new(counters.ScopeCount, counters.UnreconciledCount, counters.ExhaustedCount);
}
