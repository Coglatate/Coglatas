using System.Globalization;
using Coglatas.Application.Common;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;

namespace Coglatas.Application.Forms.SurveyManagement;

public sealed record AqEventLifecycle(string Title, string State, string Revision, Guid WorkspaceId);
public sealed record AqEventManagementHistoryItem(Guid Id, DateTimeOffset RecordedAtUtc, string Kind, Guid? ActorRef, Guid? TargetRef);
public sealed record AqEventHistoryAudit(Guid Id, DateTimeOffset RecordedAtUtc, string Action, Guid? ActorRef, Guid? TargetRef);
public sealed record AqEventHistoryActions(string[] Event, string[] LegacyEvent, string[] Presentation, string[] Campaign, string[] Target,
    string QrGeneration, string LinkCopy, string[] Invitation, string[] Report, bool Visibility, bool VoidSubmission,
    bool AggregateExport, bool DetailExport);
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
        var scope = await RequireLifecycleAuthorityAsync(eventId, token, historyOnly: true);
        if (!scope.IsSuccess)
            return Failure<AqManagementPage<AqEventManagementHistoryItem>>(scope.ErrorDetail!);

        var current = scope.Value!;
        var canReadInvitations = await HasAsync(current.Actor, current.Project.WorkspaceId, "feedback.invite.approve", token);
        var canReadFeedback = await HasAsync(current.Actor, current.Project.WorkspaceId, "feedback.read.managed", token);
        var canReadModeration = canReadFeedback &&
            await HasAsync(current.Actor, current.Project.WorkspaceId, "feedback.moderate", token);
        var canReadVoids = canReadFeedback &&
            await HasAsync(current.Actor, current.Project.WorkspaceId, "feedback.submission.void", token);
        var canReadAggregateExports = canReadFeedback &&
            await HasAsync(current.Actor, current.Project.WorkspaceId, "feedback.export.aggregate", token);
        var canReadDetailExports = canReadFeedback &&
            await HasAsync(current.Actor, current.Project.WorkspaceId, "feedback.export.detail", token);
        var actions = new AqEventHistoryActions(
            Event: ["aq.event.archive", "aq.event.restore", "aq.event.publish", "aq.event.settings.update",
                "aq.event.appearance.update", "aq.program.code.rotate", "aq.program.code.revoke"],
            LegacyEvent: ["EventCreated", "EventUpdated", "EventArchived"],
            Presentation: ["aq.presentation.create", "aq.presentation.update", "aq.presentation.assignments.update", "aq.presentation.results.update"],
            Campaign: ["aq.campaign.create", "aq.campaign.settings.update"],
            Target: ["aq.target.create", "aq.target.settings.update", "aq.target.code.rotate", "aq.target.code.revoke"],
            QrGeneration: QrGenerationAction, LinkCopy: TargetLinkCopyAction,
            Invitation: canReadInvitations
                ? ["FeedbackInvitation.Issued", "FeedbackInvitation.approve", "FeedbackInvitation.accept",
                   "FeedbackInvitation.decline", "FeedbackInvitation.revoke", "FeedbackInvitation.Expired",
                   "FeedbackInvitation.EligibilityEnded"]
                : [],
            Report: canReadModeration ? ["Feedback.ReportOpened", "Feedback.ReportDisposed", "Feedback.ReportFollowUpTaskCreated"] : [],
            Visibility: canReadModeration,
            VoidSubmission: canReadVoids, AggregateExport: canReadAggregateExports, DetailExport: canReadDetailExports);
        var query = "event-management-history" + (canReadInvitations ? ":invitations" : "") +
            (canReadModeration ? ":moderation" : "") + (canReadVoids ? ":voids" : "") +
            (canReadAggregateExports ? ":aggregate-exports" : "") + (canReadDetailExports ? ":detail-exports" : "");
        if (pageSize is < 1 or > 100 || !TryReadCursor<AuditLog>(cursor, eventId, out var after, query))
            return Invalid<AqManagementPage<AqEventManagementHistoryItem>>("The cursor or page size is invalid.");

        var visibility = await privacy.VisibleFormsAsync(current.Actor, current.Project.WorkspaceId, token);
        var rows = await store.PageEventManagementHistoryAsync(eventId, actions, visibility, after, pageSize + 1, token);
        var items = rows.Take(pageSize).Select(ToEventManagementHistoryItem).ToArray();
        var next = rows.Count > pageSize ? MakeCursor<AuditLog>(items[^1].Id, eventId, query) : null;
        return Success(new AqManagementPage<AqEventManagementHistoryItem>(items, next));
    }

    private static AqEventManagementHistoryItem ToEventManagementHistoryItem(AqEventHistoryAudit entry) =>
        new(entry.Id, entry.RecordedAtUtc, entry.Action switch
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
            "aq.presentation.create" => "presentation-created",
            "aq.presentation.update" => "presentation-edited",
            "aq.presentation.assignments.update" => "presentation-assignments-updated",
            "aq.presentation.results.update" => "presentation-results-settings-updated",
            "aq.campaign.create" => "campaign-created",
            "aq.campaign.settings.update" => "campaign-updated",
            "aq.target.create" => "target-created",
            "aq.target.settings.update" => "target-updated",
            "aq.target.code.rotate" => "survey-link-issued",
            "aq.target.code.revoke" => "survey-link-revoked",
            QrGenerationAction => "qr-generated",
            TargetLinkCopyAction => "survey-link-copied",
            "FeedbackInvitation.Issued" => "feedback-access-invited",
            "FeedbackInvitation.approve" => "feedback-access-approved",
            "FeedbackInvitation.accept" => "feedback-access-accepted",
            "FeedbackInvitation.decline" => "feedback-access-declined",
            "FeedbackInvitation.revoke" => "feedback-access-revoked",
            "FeedbackInvitation.Expired" => "feedback-access-expired",
            "FeedbackInvitation.EligibilityEnded" => "feedback-access-eligibility-ended",
            "Feedback.ReportOpened" => "feedback-report-opened",
            "Feedback.ReportDisposed" => "feedback-report-disposed",
            "Feedback.ReportFollowUpTaskCreated" => "feedback-report-follow-up-created",
            "Feedback.VisibilityChanged" => "feedback-visibility-changed",
            "Feedback.SubmissionVoided" => "feedback-submission-voided",
            "SurveyFeedbackCsvRequested" or IFeedbackExportEnrollment.AuditAction => "feedback-export-requested",
            "SurveyFeedbackCsvGrantIssued" or IFeedbackExportStoredGrantBoundary.IssuanceAuditAction => "feedback-export-grant-issued",
            "SurveyFeedbackCsvDeliveryAuthorized" or "SurveyFeedbackJsonDeliveryAuthorized" or "SurveyFeedbackXlsxDeliveryAuthorized"
                or "SurveyFeedbackPdfDeliveryAuthorized" => "feedback-export-delivery-authorized",
            IFeedbackExportStoredMutationBoundary.CancellationAuditAction => "feedback-export-cancelled",
            _ => throw new InvalidOperationException("Unexpected Event management audit action."),
        }, entry.ActorRef, entry.TargetRef);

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

    private async Task<Result<EventScope>> RequireLifecycleAuthorityAsync(Guid eventId, CancellationToken token,
        bool historyOnly = false)
    {
        var scope = await RequireEventAsync(eventId, Manage, token, includeArchived: true);
        if (!scope.IsSuccess)
            return scope;
        var current = scope.Value!;
        return (historyOnly || !current.Event.IsDeleted) &&
            await eventAuthorization.CanManageLifecycleAsync(current.Actor, current.Event, token)
            ? scope : NotFound<EventScope>();
    }

    private static AqEventLifecycle ToEventLifecycle(ActivityEvent activity, Guid workspaceId) => new(activity.Title,
        activity.Status.ToString().ToLowerInvariant(), Revision(activity), workspaceId);

    private static string Revision(ActivityEvent activity) =>
        string.Create(CultureInfo.InvariantCulture, $"{(int)activity.Status}:{(activity.UpdatedAt ?? activity.CreatedAt).UtcTicks}");
}
