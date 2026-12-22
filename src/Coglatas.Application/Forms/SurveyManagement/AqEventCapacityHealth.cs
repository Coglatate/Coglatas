using System.Globalization;
using System.Text.Json.Serialization;
using Coglatas.Application.Common;
using Coglatas.Application.Forms.PublicSurveys;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;

namespace Coglatas.Application.Forms.SurveyManagement;

public sealed record AqEventCapacityCounters(bool IsTarget, long ScopeCount, long UnreconciledCount,
    long ExhaustedCount, decimal AcceptedCount);

public sealed record AqCapacityHealth(long ScopeCount, long UnreconciledCount, long ExhaustedCount);

public sealed record AqEventCapacityHealth(bool Archived, string? CumulativeAcceptedCount, bool? CapacityTotalsAgree,
    AqCapacityHealth Campaigns, AqCapacityHealth Targets, AqEventAssignmentCounts Assignments, AqEventReceptionWindow Reception,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] AqEventFeedbackCounts? Feedback = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? OpenModerationReports = null);

public sealed record AqEventReceptionWindow(string State, DateTimeOffset? StartsAtUtc, DateTimeOffset? EndsAtUtc,
    long? RemainingSeconds, string? TimeZoneId);

public sealed record AqEventAssignmentCounts(long Presentations, long WithoutPresenter, long WithoutReviewer, long PendingRoster);

public sealed record AqEventFeedbackCounts(string Responses, string RespondingPresentations, bool Partial);
public sealed record AqEventFeedbackCountSnapshot(long Responses, long RespondingPresentations, bool Partial);

public sealed partial class AqSurveyManagementService
{
    public async Task<Result<AqEventCapacityHealth>> ReadEventCapacityHealthAsync(Guid eventId, CancellationToken token)
    {
        var scope = await RequireEventAsync(eventId, Manage, token, includeArchived: true);
        if (!scope.IsSuccess)
            return Failure<AqEventCapacityHealth>(scope.ErrorDetail!);

        var counters = await store.ReadEventCapacityAsync(eventId, token);
        const string readManagedFeedback = "feedback.read.managed";
        var workspaceId = scope.Value!.Project.WorkspaceId;
        var feedback = await HasAsync(scope.Value.Actor, workspaceId, readManagedFeedback, token)
            ? await store.ReadEventFeedbackCountsAsync(eventId, scope.Value.Project.Id, token)
            : null;
        var assignments = await store.ReadEventAssignmentCountsAsync(eventId, scope.Value.Project.Id, workspaceId, token);
        const string moderateFeedback = "feedback.moderate";
        var reports = feedback is not null && await HasAsync(scope.Value.Actor, workspaceId, moderateFeedback, token)
            ? (long?)await store.CountEventOpenModerationReportsAsync(eventId, scope.Value.Project.Id, token)
            : null;
        var settings = await store.FindAsync<EventFeedbackSettings>(row => row.EventId == eventId, token);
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
        var canReadFeedback = feedback is not null && await HasAsync(current.Value.Actor, workspaceId, readManagedFeedback, token);
        var reportCount = canReadFeedback && reports is { } total &&
            await HasAsync(current.Value.Actor, workspaceId, moderateFeedback, token)
            ? total.ToString(CultureInfo.InvariantCulture)
            : null;
        return Success(new AqEventCapacityHealth(current.Value.Event.Status == EventStatus.Archived,
            accepted, totalsAgree, ToHealth(campaigns), ToHealth(targets), assignments,
            ReadEventReceptionWindow(current.Value, settings, clock.UtcNow),
            canReadFeedback && feedback is not null
                ? new AqEventFeedbackCounts(feedback.Responses.ToString(CultureInfo.InvariantCulture),
                    feedback.RespondingPresentations.ToString(CultureInfo.InvariantCulture), feedback.Partial)
                : null, reportCount));
    }

    private static AqEventReceptionWindow ReadEventReceptionWindow(EventScope scope, EventFeedbackSettings? settings,
        DateTimeOffset now)
    {
        if (settings is null)
            return new("unconfigured", null, null, null, null);

        var enabled = scope.Event.Status == EventStatus.Published &&
            scope.Project.Status is not (ProjectStatus.Completed or ProjectStatus.Suspended or ProjectStatus.Archived or ProjectStatus.Deleted);
        var state = AqPublicSurveyService.ReceptionClosedReason(settings, enabled, now) ?? "open";
        return new(state, settings.StartsAtUtc, settings.EndsAtUtc,
            state == "open" ? (long)Math.Ceiling((settings.EndsAtUtc - now).TotalSeconds) : null, settings.TimeZoneId);
    }

    private static AqCapacityHealth ToHealth(AqEventCapacityCounters? counters) => counters is null
        ? new(0, 0, 0) : new(counters.ScopeCount, counters.UnreconciledCount, counters.ExhaustedCount);
}
