using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;

namespace Coglatas.Application.Forms.SurveyManagement;

public sealed partial class AqSurveyManagementService
{
    public async Task<bool> CanShareWorkspaceEditorPresenceAsync(
        Guid tenantId, Guid actor, Guid workspaceId, Guid formId, CancellationToken token)
    {
        if (tenantId != currentTenant.TenantId || formId == Guid.Empty ||
            !await CanOpenWorkspaceCatalogueAsync(actor, workspaceId, token))
            return false;

        return await store.FindAsync<FormDefinition>(form => form.Id == formId && form.TenantId == tenantId &&
            form.WorkspaceId == workspaceId && form.Purpose == FormPurpose.Survey &&
            form.Status != FormStatus.Archived && form.DeletedAt == null, token) is not null;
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
