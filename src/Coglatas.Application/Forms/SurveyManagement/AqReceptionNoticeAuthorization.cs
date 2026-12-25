using Coglatas.Application.Notifications;
using Coglatas.Domain.Entities;

namespace Coglatas.Application.Forms.SurveyManagement;

public sealed class AqReceptionNoticeAuthorization(
    IAqSurveyManagementStore store, AqManagedEventAuthorization events, AqWorkspaceSurveyPrivacy privacy)
{
    public async Task<(Guid EventId, Guid WorkspaceId)?> ResolveAsync(
        Guid targetId, Guid recipientId, string? logicalKey, CancellationToken cancellationToken)
    {
        if (!AqReceptionNotice.TryReadLogicalKey(logicalKey, targetId, out var targetRevision, out var preferenceId, out var preferenceVersion))
            return null;

        var target = await store.FindAsync<SurveyTarget>(row => row.Id == targetId, cancellationToken);
        if (target is null || target.VersionNo < targetRevision)
            return null;

        var preference = await store.FindAsync<SurveyReceptionNoticeSubscription>(row =>
            row.Id == preferenceId && row.EventId == target.EventId && row.UserId == recipientId &&
            row.Enabled && row.VersionNo == preferenceVersion, cancellationToken);
        if (preference is null)
            return null;

        var scope = await events.ReadAsync(target.EventId, recipientId, AqManagedEventAuthorization.ManageCapability, cancellationToken);
        return scope is { } current &&
            await privacy.AllowsFormAsync(recipientId, current.Project.WorkspaceId, target.FormDefinitionId, cancellationToken)
            ? (current.Event.Id, current.Project.WorkspaceId) : null;
    }
}
