using System.Linq.Expressions;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;

namespace Coglatas.Application.Forms.SurveyManagement;

public interface IAqLinkedSurveyPrivacy
{
    Task<bool> AllowsLinkedFeedbackAsync(Guid tenantId, Guid actor, Guid workspaceId,
        Guid eventId, Guid? presentationId, CancellationToken token);
}

public sealed class AqWorkspaceSurveyPrivacy(
    IAqSurveyManagementStore store, ICurrentTenant currentTenant, IUserRepository users) : IAqLinkedSurveyPrivacy
{
    internal async Task<(bool Teacher, bool Administrator)> ReadAudienceAsync(
        Guid actor, Guid workspaceId, CancellationToken token)
    {
        if (currentTenant is not { IsAvailable: true, IsPlatformScope: false })
            return (false, false);

        var tenantId = currentTenant.TenantId;
        var user = (await users.GetActiveByIdsAsync([actor], token)).SingleOrDefault(candidate => candidate.Id == actor);
        var membership = await store.FindAsync<TenantUser>(row => row.TenantId == tenantId && row.UserId == actor &&
            row.Status == TenantUserStatus.Active, token);
        if (user is not { Status: UserStatus.Active, DeletedAt: null } || membership is null)
            return (false, false);

        // Resolve the persisted role. A dual-role actor uses the administrator choice.
        if (user.SystemRole is SystemRole.Admin or SystemRole.PlatformAdmin or SystemRole.PlatformOperator ||
            membership.Role is TenantUserRole.Owner or TenantUserRole.Admin)
            return (false, true);

        var workspaceMembership = await store.FindAsync<WorkspaceMember>(row => row.TenantId == tenantId &&
            row.WorkspaceId == workspaceId && row.UserId == actor && row.Status == MembershipStatus.Active, token);
        if (workspaceMembership?.Role is WorkspaceRole.Owner or WorkspaceRole.Admin)
            return (false, true);

        return (user.SystemRole == SystemRole.Teacher || workspaceMembership?.Role == WorkspaceRole.Adviser, false);
    }

    internal async Task<Expression<Func<FormDefinition, bool>>> VisibleFormsAsync(
        Guid actor, Guid workspaceId, CancellationToken token)
    {
        var (teacher, administrator) = await ReadAudienceAsync(actor, workspaceId, token);
        var tenantId = currentTenant.TenantId;
        return form => form.TenantId == tenantId &&
            (form.WorkspaceId == null || form.GroupId != null || form.ProjectId != null ||
             form.Purpose != FormPurpose.Survey ||
             (form.WorkspaceId == workspaceId &&
                (form.CreatedByUserId == actor ||
                 (!form.WorkspaceTeachersExcluded && !form.WorkspaceAdministratorsExcluded) ||
                 (teacher && !form.WorkspaceTeachersExcluded) ||
                 (administrator && !form.WorkspaceAdministratorsExcluded))));
    }

    internal async Task<bool> AllowsFormAsync(
        Guid actor, Guid workspaceId, Guid formId, CancellationToken token)
    {
        var visibility = await VisibleFormsAsync(actor, workspaceId, token);
        return await store.HasVisibleFormAsync(formId, visibility, token);
    }

    public async Task<bool> AllowsLinkedFeedbackAsync(Guid tenantId, Guid actor, Guid workspaceId,
        Guid eventId, Guid? presentationId, CancellationToken token)
    {
        if (currentTenant is not { IsAvailable: true, IsPlatformScope: false } || currentTenant.TenantId != tenantId)
            return false;
        if (!await store.HasRestrictedSurveyLinkAsync(tenantId, actor, eventId, presentationId,
                teacher: false, administrator: false, cancellationToken: token))
            return true;
        var (teacher, administrator) = await ReadAudienceAsync(actor, workspaceId, token);
        return (teacher || administrator) && !await store.HasRestrictedSurveyLinkAsync(tenantId, actor, eventId,
            presentationId, teacher, administrator, token);
    }
}
