using System.Globalization;
using Coglatas.Application.Common;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;

namespace Coglatas.Application.Forms.SurveyManagement;

public sealed record AqEventLifecycle(string Title, string State, string Revision, Guid WorkspaceId);
public sealed record AqEventManagementHistoryItem(Guid Id, DateTimeOffset RecordedAtUtc, string Kind, Guid? ActorRef);
public sealed record AqChangeEventLifecycleRequest(string State, string ExpectedRevision);

public sealed partial class AqSurveyManagementService
{
    public async Task<Result<AqEventLifecycle>> ReadEventLifecycleAsync(Guid eventId, CancellationToken token)
    {
        var scope = await RequireLifecycleAuthorityAsync(eventId, token);
        return scope.IsSuccess ? Success(ToEventLifecycle(scope.Value!.Event, scope.Value.Project.WorkspaceId)) : Failure<AqEventLifecycle>(scope.ErrorDetail!);
    }

    public async Task<Result<AqManagementPage<AqEventManagementHistoryItem>>> ReadEventManagementHistoryAsync(
        Guid eventId, string? cursor, int pageSize, CancellationToken token)
    {
        var scope = await RequireLifecycleAuthorityAsync(eventId, token);
        if (!scope.IsSuccess)
            return Failure<AqManagementPage<AqEventManagementHistoryItem>>(scope.ErrorDetail!);

        string[] aqActions = ["aq.event.archive", "aq.event.restore", "aq.event.publish", "aq.event.settings.update",
            "aq.event.appearance.update", "aq.program.code.rotate", "aq.program.code.revoke"];
        string[] eventActions = ["EventCreated", "EventUpdated", "EventArchived"];
        return await PageAsync<AuditLog, AqEventManagementHistoryItem>(
            (after, take, ct) => store.PageEventManagementHistoryAsync(eventId, aqActions, eventActions, after, take, ct),
            eventId, cursor, pageSize, ToEventManagementHistoryItem, token, "event-management-history");
    }

    private static AqEventManagementHistoryItem ToEventManagementHistoryItem(AuditLog entry) =>
        new(entry.Id, entry.CreatedAt, entry.Action switch
        {
            "EventCreated" => "created",
            "EventUpdated" => "edited",
            "EventArchived" or "aq.event.archive" => "archived",
            "aq.event.restore" => "restored",
            "aq.event.publish" => "published",
            "aq.event.settings.update" => "settings-updated",
            "aq.event.appearance.update" => "appearance-updated",
            "aq.program.code.rotate" => "program-link-issued",
            "aq.program.code.revoke" => "program-link-revoked",
            _ => throw new InvalidOperationException("Unexpected Event management audit action."),
        }, entry.ActorUserId);

    public Task<Result<bool>> ChangeEventLifecycleAsync(Guid eventId, AqChangeEventLifecycleRequest request,
        CancellationToken cancellationToken) => store.WriteAsync(async token =>
    {
        var authority = await RequireLifecycleAuthorityAsync(eventId, token);
        if (!authority.IsSuccess)
            return Failure<bool>(authority.ErrorDetail!);
        if (request.State is not ("archived" or "draft") || request.ExpectedRevision is not { Length: > 0 and <= 80 })
            return Invalid<bool>("Select an Event lifecycle action and supply the reviewed revision.");

        var scope = authority.Value!;
        var activity = scope.Event;
        var archive = request.State == "archived";
        if (Revision(activity) != request.ExpectedRevision || archive == (activity.Status == EventStatus.Archived))
            return Conflict<bool>("Reload the Event before changing its lifecycle.");
        if (!archive && scope.Project.Status is ProjectStatus.Completed or ProjectStatus.Suspended or ProjectStatus.Archived or ProjectStatus.Deleted)
            return Conflict<bool>("The Project is unavailable for Event restoration.");

        // Leave reception and distribution closed when the Event returns to draft.
        var settings = await store.FindAsync<EventFeedbackSettings>(row => row.EventId == eventId, token);
        if (settings is { ReceptionStopped: false })
            settings.SetReception(settings.VersionNo, settings.StartsAtUtc, settings.EndsAtUtc, settings.TimeZoneId, true);
        if (settings is { IsProgramPublished: true })
            settings.SetProgram(settings.VersionNo, false, settings.ProgramFields, presenterNamesApproved: false);
        await store.RevokeEventPublicCodesAsync(eventId, clock.UtcNow, token);

        var previous = activity.Status;
        activity.Status = archive ? EventStatus.Archived : EventStatus.Draft;
        await AuditAsync(scope.Actor, archive ? "aq.event.archive" : "aq.event.restore", eventId, token,
            new Dictionary<string, object?> { ["previousStatus"] = previous.ToString(), ["status"] = activity.Status.ToString() });
        return Success(true);
    }, cancellationToken);

    private async Task<Result<EventScope>> RequireLifecycleAuthorityAsync(Guid eventId, CancellationToken token)
    {
        var scope = await RequireEventAsync(eventId, Manage, token, includeArchived: true);
        if (!scope.IsSuccess)
            return scope;
        var current = scope.Value!;
        return !current.Event.IsDeleted && await eventAuthorization.CanManageLifecycleAsync(current.Actor, current.Event, token)
            ? scope : NotFound<EventScope>();
    }

    private static AqEventLifecycle ToEventLifecycle(ActivityEvent activity, Guid workspaceId) => new(activity.Title,
        activity.Status.ToString().ToLowerInvariant(), Revision(activity), workspaceId);

    private static string Revision(ActivityEvent activity) =>
        string.Create(CultureInfo.InvariantCulture, $"{(int)activity.Status}:{(activity.UpdatedAt ?? activity.CreatedAt).UtcTicks}");
}
