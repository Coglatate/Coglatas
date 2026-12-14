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
        if (form is null)
            return false;

        var parentWorkspace = await ResolveFormWorkspaceAsync(form.WorkspaceId, form.GroupId, form.ProjectId, token);
        return parentWorkspace == workspaceId &&
            await forms.CanCreateForm(actor, form.WorkspaceId, form.GroupId, form.ProjectId, token) &&
            await HasAsync(actor, workspaceId, EditQuestions, token);
    }

    public async Task<IReadOnlySet<string>> ReadWorkspaceEditorPresenceQuestionsAsync(
        Guid workspaceId, Guid formId, CancellationToken token)
    {
        if (!currentUser.IsAuthenticated || currentUser.UserId is not { } actor ||
            !await CanShareWorkspaceEditorPresenceAsync(currentTenant.TenantId, actor, workspaceId, formId, token))
            return new HashSet<string>(StringComparer.Ordinal);

        var draft = await FindDraftAsync(formId, forTarget: false, token);
        return draft?.ReadQuestions().Select(question => question.Field.FieldKey).ToHashSet(StringComparer.Ordinal)
            ?? new HashSet<string>(StringComparer.Ordinal);
    }
}
