using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;

namespace Coglatas.Application.Forms.SurveyManagement;

public sealed partial class AqSurveyManagementService
{
    public async Task<bool> CanShareWorkspaceEditorPresenceAsync(
        Guid tenantId, Guid actor, Guid workspaceId, Guid formId, CancellationToken token)
    {
        if (currentTenant is not { IsAvailable: true, IsPlatformScope: false } ||
            tenantId != currentTenant.TenantId || workspaceId == Guid.Empty || formId == Guid.Empty)
            return false;

        var form = await store.FindAsync<FormDefinition>(form => form.Id == formId && form.TenantId == tenantId &&
            form.Purpose == FormPurpose.Survey && form.Status != FormStatus.Archived && form.DeletedAt == null, token);
        if (form is null || (form is { WorkspaceId: { } directWorkspace, GroupId: null, ProjectId: null } &&
            !await AllowsWorkspaceSurveyManagedAccessAsync(actor, directWorkspace, formId, token)))
            return false;

        var parentWorkspace = await ResolveFormWorkspaceAsync(form.WorkspaceId, form.GroupId, form.ProjectId, token);
        return parentWorkspace == workspaceId &&
            await forms.CanCreateForm(actor, form.WorkspaceId, form.GroupId, form.ProjectId, token) &&
            await HasAsync(actor, workspaceId, EditQuestions, token);
    }

    public async Task<bool> CanShareTargetEditorPresenceAsync(
        Guid tenantId, Guid actor, Guid workspaceId, Guid targetId, CancellationToken token)
    {
        if (currentTenant is not { IsAvailable: true, IsPlatformScope: false } ||
            tenantId != currentTenant.TenantId || workspaceId == Guid.Empty || targetId == Guid.Empty)
            return false;

        var target = await store.FindAsync<SurveyTarget>(row => row.Id == targetId && row.TenantId == tenantId, token);
        if (target is null)
            return false;

        var scope = await eventAuthorization.ReadAsync(target.EventId, actor, EditQuestions, token);
        return scope is { } context && context.Project.WorkspaceId == workspaceId &&
            await privacy.AllowsFormAsync(actor, workspaceId, target.FormDefinitionId, token);
    }

    public async Task<IReadOnlySet<string>> ReadWorkspaceEditorPresenceQuestionsAsync(
        Guid workspaceId, Guid ownerId, CancellationToken token, bool forTarget = false)
    {
        if (!currentUser.IsAuthenticated || currentUser.UserId is not { } actor)
            return new HashSet<string>(StringComparer.Ordinal);
        var authorized = forTarget
            ? await CanShareTargetEditorPresenceAsync(currentTenant.TenantId, actor, workspaceId, ownerId, token)
            : await CanShareWorkspaceEditorPresenceAsync(currentTenant.TenantId, actor, workspaceId, ownerId, token);
        if (!authorized)
            return new HashSet<string>(StringComparer.Ordinal);

        var draft = await FindDraftAsync(ownerId, forTarget, token);
        return draft?.ReadQuestions().Select(question => question.Field.FieldKey).ToHashSet(StringComparer.Ordinal)
            ?? new HashSet<string>(StringComparer.Ordinal);
    }
}
