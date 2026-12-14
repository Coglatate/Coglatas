using Coglatas.Application.Common;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;

namespace Coglatas.Application.Forms.SurveyManagement;

public sealed partial class AqSurveyManagementService
{
    public async Task<Result<AqManagementPage<AqFormSummary>>> ListScopedSurveyFormsAsync(
        Guid workspaceId, string ownerType, Guid ownerId, string? cursor, int pageSize, string? state,
        CancellationToken token)
    {
        if (!currentUser.IsAuthenticated || currentUser.UserId is not { } actor)
            return Failure<AqManagementPage<AqFormSummary>>(new("AuthenticationRequired", "Sign in to continue."));
        if (ownerType is not ("group" or "project") || state is not (null or "active" or "archived"))
            return Invalid<AqManagementPage<AqFormSummary>>("The catalogue scope or state is invalid.");

        Guid? groupId = ownerType == "group" ? ownerId : null;
        Guid? projectId = ownerType == "project" ? ownerId : null;
        if (workspaceId == Guid.Empty || ownerId == Guid.Empty ||
            currentTenant is not { IsAvailable: true, IsPlatformScope: false } ||
            await ResolveFormWorkspaceAsync(null, groupId, projectId, token) != workspaceId ||
            !await forms.CanCreateForm(actor, null, groupId, projectId, token) ||
            !await HasAsync(actor, workspaceId, EditQuestions, token))
            return NotFound<AqManagementPage<AqFormSummary>>();

        var archived = state == "archived";
        var canReadHistory = await HasAsync(actor, workspaceId, Manage, token);
        if (archived && !canReadHistory)
            return NotFound<AqManagementPage<AqFormSummary>>();

        var tenantId = currentTenant.TenantId;
        return await PageAsync<FormDefinition, AqFormSummary>(
            form => form.TenantId == tenantId && form.Purpose == FormPurpose.Survey && form.DeletedAt == null
                && form.WorkspaceId == null && form.GroupId == groupId && form.ProjectId == projectId
                && (archived ? form.Status == FormStatus.Archived : form.Status != FormStatus.Archived),
            ownerId, cursor, pageSize, form => ToFormSummary(form) with { CanReadHistory = canReadHistory },
            token, $"standalone-{workspaceId:D}-{ownerType}-{(archived ? "archived" : "active")}");
    }
}
