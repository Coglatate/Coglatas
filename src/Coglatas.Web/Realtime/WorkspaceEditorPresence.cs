using Coglatas.Application.Auth;
using Coglatas.Application.Common;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Forms.SurveyManagement;
using Coglatas.Application.Realtime;
using Coglatas.Application.Workspaces;

namespace Coglatas.Web.Realtime;

public sealed record WorkspaceEditorCollaborator(Guid UserId, string DisplayName, string SaveState, string? QuestionKey);

public sealed class WorkspaceEditorPresence(
    WorkspaceEditorPresenceRegistry presence,
    HubSubscriptionRegistry subscriptions,
    AqSurveyManagementService surveys,
    IUserSessionService sessions,
    ICurrentTenant tenant,
    ICurrentUser user,
    IWorkspaceMemberProjectionService members,
    IClock clock)
{
    public async Task<Result<WorkspaceEditorCollaborator[]>> UpdateAsync(
        Guid workspaceId, Guid formId, WorkspaceEditorHeartbeat request, CancellationToken token, bool forTarget = false)
    {
        var receivedAt = clock.UtcNow;
        if (request.ConnectionId is not { Length: > 0 and <= 128 } || request.Sequence <= 0 ||
            request.SaveState is not ("idle" or "editing" or "saving" or "left") || request.QuestionKey is { Length: > 128 })
        {
            return Result<WorkspaceEditorCollaborator[]>.Failure(
                new ApplicationErrorDetail("ValidationFailed", "Supply a valid editor presence update."));
        }

        if (!user.IsAuthenticated || !tenant.IsAvailable || tenant.IsPlatformScope ||
            user.UserId is not { } actor || user.SessionId is not { } sessionId)
            return Denied();

        var subscription = subscriptions.GetForTarget(tenant.TenantId, RealtimeSubscriptionType.Workspace, workspaceId)
            .SingleOrDefault(candidate => candidate.UserId == actor && candidate.SessionId == sessionId &&
                candidate.ConnectionId == request.ConnectionId);
        if (subscription is null || !await CurrentEditorAsync(subscription, formId, forTarget, token))
            return Denied();

        var snapshot = presence.Read(tenant.TenantId, workspaceId, formId, receivedAt, forTarget);
        var questions = request.QuestionKey is not null || snapshot.Any(lease => lease.QuestionKey is not null)
            ? await surveys.ReadWorkspaceEditorPresenceQuestionsAsync(workspaceId, formId, token, forTarget)
            : null;
        request = request with { QuestionKey = VisibleQuestion(request.QuestionKey, questions) };

        if (!subscriptions.IsRegistered(subscription))
            return Denied();
        if (!presence.TryRecord(subscription, formId, request, receivedAt, clock.UtcNow, forTarget))
        {
            return Result<WorkspaceEditorCollaborator[]>.Failure(
                new ApplicationErrorDetail("PresenceUnavailable", "Editor presence is temporarily unavailable."));
        }

        if (request.SaveState == "left")
            return Result<WorkspaceEditorCollaborator[]>.Success([]);

        var seen = new HashSet<Guid> { actor };
        var collaborators = new List<(WorkspaceEditorLease Lease, WorkspaceEditorCollaborator View)>();
        foreach (var lease in snapshot)
        {
            var colleague = lease.Subscription;
            if (seen.Contains(colleague.UserId) || !presence.IsCurrent(lease, clock.UtcNow) ||
                !subscriptions.IsRegistered(colleague))
                continue;

            var profile = await members.GetAsync(workspaceId, colleague.UserId, token);
            if (!profile.IsSuccess || !await CurrentEditorAsync(colleague, formId, forTarget, token))
                continue;

            seen.Add(colleague.UserId);
            collaborators.Add((lease, new WorkspaceEditorCollaborator(colleague.UserId, profile.Value!.DisplayName,
                lease.SaveState, VisibleQuestion(lease.QuestionKey, questions))));
            if (collaborators.Count == 12)
                break;
        }

        if (!await CurrentEditorAsync(subscription, formId, forTarget, token))
            return Denied();

        var now = clock.UtcNow;
        return Result<WorkspaceEditorCollaborator[]>.Success(collaborators
            .Where(item => subscriptions.IsRegistered(item.Lease.Subscription) && presence.IsCurrent(item.Lease, now))
            .Select(item => item.View).ToArray());
    }

    private async Task<bool> CurrentEditorAsync(HubSubscription subscription, Guid formId, bool forTarget, CancellationToken token) =>
        subscriptions.IsRegistered(subscription) &&
        (await sessions.ValidateSessionAsync(subscription.UserId, subscription.SessionId, subscription.TenantId,
            requireActiveTenantMembership: true, token)).IsValid &&
        (forTarget
            ? await surveys.CanShareTargetEditorPresenceAsync(subscription.TenantId, subscription.UserId,
                subscription.ResourceId, formId, token)
            : await surveys.CanShareWorkspaceEditorPresenceAsync(subscription.TenantId, subscription.UserId,
                subscription.ResourceId, formId, token)) &&
        subscriptions.IsRegistered(subscription);

    private static string? VisibleQuestion(string? questionKey, IReadOnlySet<string>? questions) =>
        questionKey is not null && questions?.Contains(questionKey) == true ? questionKey : null;

    private static Result<WorkspaceEditorCollaborator[]> Denied() =>
        Result<WorkspaceEditorCollaborator[]>.Failure(new ApplicationErrorDetail("NotFound", "The resource was not found."));
}
