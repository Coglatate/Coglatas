using System.Text.Json.Serialization;
using Coglatas.Application.Common;
using Coglatas.Domain.Entities;

namespace Coglatas.Application.Forms.SurveyManagement;

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record AqSetReceptionNoticeSubscriptionRequest(long? ExpectedVersionNo, bool? Enabled);

public sealed record AqReceptionNoticeSubscription(long VersionNo, bool Enabled, bool Available);

public sealed record AqReceptionStopNoticePolicy(bool Enabled)
{
    public const string ConfigurationKey = "AQ:EnableReceptionStopNotices";
}

public sealed partial class AqSurveyManagementService
{
    public async Task<Result<AqReceptionNoticeSubscription>> ReadReceptionNoticeSubscriptionAsync(
        Guid eventId, CancellationToken cancellationToken)
    {
        var scope = await RequireEventAsync(eventId, Manage, cancellationToken);
        if (!scope.IsSuccess)
            return Failure<AqReceptionNoticeSubscription>(scope.ErrorDetail!);

        var current = await FindOwnReceptionNoticeSubscriptionAsync(scope.Value!, cancellationToken);
        return Success(ToReceptionNoticeSubscription(current));
    }

    public Task<Result<AqReceptionNoticeSubscription>> SetReceptionNoticeSubscriptionAsync(
        Guid eventId, AqSetReceptionNoticeSubscriptionRequest request, CancellationToken cancellationToken) =>
        WriteEventAsync(eventId, Manage, async (scope, token) =>
        {
            if (request.ExpectedVersionNo is not >= 0 || request.Enabled is not { } enabled)
                return Invalid<AqReceptionNoticeSubscription>("Supply the current subscription version and the enabled state.");

            var current = await FindOwnReceptionNoticeSubscriptionAsync(scope, token);
            if ((current?.VersionNo ?? 0) != request.ExpectedVersionNo)
                return Failure<AqReceptionNoticeSubscription>(
                    new("RowVersionConflict", "Reload your reception notice preference before changing it."));
            if ((current?.Enabled ?? false) == enabled)
                return Success(ToReceptionNoticeSubscription(current));

            if (current is null)
            {
                current = SurveyReceptionNoticeSubscription.Enroll(scope.Event, scope.Actor);
                store.Add(current);
            }
            else
            {
                current.SetEnabled(request.ExpectedVersionNo.Value, enabled);
            }

            await AuditAsync(scope.Actor, "aq.event.reception-notice.subscription", eventId, token,
                new Dictionary<string, object?> { ["enabled"] = enabled, ["versionNo"] = current.VersionNo });
            return Success(ToReceptionNoticeSubscription(current));
        }, cancellationToken);

    private async Task RecordReceptionStopNoticeAsync(SurveyTarget target, CancellationToken cancellationToken)
    {
        var sequence = await store.FindAsync<SurveyEventReceptionNoticeSequence>(
            row => row.EventId == target.EventId, cancellationToken);
        store.Add(SurveyReceptionStopNoticeIntent.Record(target, sequence?.LastEnrollmentOrdinal ?? 0, clock.UtcNow));
    }

    private Task<SurveyReceptionNoticeSubscription?> FindOwnReceptionNoticeSubscriptionAsync(
        EventScope scope, CancellationToken cancellationToken) =>
        store.FindAsync<SurveyReceptionNoticeSubscription>(
            row => row.EventId == scope.Event.Id && row.UserId == scope.Actor, cancellationToken);

    private AqReceptionNoticeSubscription ToReceptionNoticeSubscription(SurveyReceptionNoticeSubscription? row) =>
        new(row?.VersionNo ?? 0, row?.Enabled ?? false, receptionStopNotices.Enabled);
}
