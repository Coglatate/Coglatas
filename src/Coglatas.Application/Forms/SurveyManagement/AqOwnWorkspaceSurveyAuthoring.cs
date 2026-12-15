using System.Linq.Expressions;
using Coglatas.Application.Common;
using Coglatas.Application.Tenancy;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;

namespace Coglatas.Application.Forms.SurveyManagement;

public sealed partial class AqSurveyManagementService
{
    // This is intentionally separate from EditQuestions and Manage. No
    // caller can turn it into general Workspace, Event or Project authority.
    private async Task<bool> HasOwnWorkspaceAuthoringAsync(Guid actor, Guid workspaceId, CancellationToken token)
    {
        if (actor == Guid.Empty || workspaceId == Guid.Empty ||
            !currentUser.IsAuthenticated || currentUser.UserId != actor ||
            currentTenant is not { IsAvailable: true, IsPlatformScope: false })
            return false;

        var tenantId = currentTenant.TenantId;
        return tenantId != Guid.Empty &&
            await store.AnyAsync<Workspace>(row => row.Id == workspaceId && row.TenantId == tenantId &&
                row.Status == WorkspaceStatus.Active && row.DeletedAt == null, token) &&
            await store.AnyAsync<WorkspaceMember>(row => row.TenantId == tenantId &&
                row.WorkspaceId == workspaceId && row.UserId == actor && row.Status == MembershipStatus.Active, token) &&
            await workspaces.CanContributeWorkspace(actor, workspaceId, token) &&
            await HasAsync(actor, workspaceId, CapabilityKeys.SurveyOwnAuthor, token);
    }

    private async Task<bool> HasOwnFormAuthoringAsync(Guid actor, FormDefinition form, CancellationToken token)
    {
        if (form.WorkspaceId is not { } workspaceId || !IsCurrentOwnedWorkspaceSurvey(form, actor, currentTenant.TenantId))
            return false;

        // Re-read the persisted owner and scope, not the request or a stale
        // tracked graph, before granting this narrower authority.
        return await HasOwnFormAuthoringAsync(actor, workspaceId, form.Id, token);
    }

    private static bool IsCurrentOwnedWorkspaceSurvey(FormDefinition form, Guid actor, Guid tenantId) =>
        form.WorkspaceId.HasValue && form.GroupId is null && form.ProjectId is null &&
        form.TenantId == tenantId && form.CreatedByUserId == actor && form.Purpose == FormPurpose.Survey &&
        form.DeletedAt is null && form.Status != FormStatus.Archived;

    internal async Task<bool> HasOwnFormAuthoringAsync(Guid actor, Guid workspaceId, Guid formId, CancellationToken token)
    {
        if (!await HasOwnWorkspaceAuthoringAsync(actor, workspaceId, token))
            return false;

        var tenantId = currentTenant.TenantId;
        return await store.AnyAsync<FormDefinition>(row => row.Id == formId && row.TenantId == tenantId &&
                row.WorkspaceId == workspaceId && row.GroupId == null && row.ProjectId == null &&
                row.CreatedByUserId == actor && row.Purpose == FormPurpose.Survey &&
                row.DeletedAt == null && row.Status != FormStatus.Archived, token);
    }

    private static AqFormSummary ToOwnWorkspaceFormSummary(FormDefinition form, Guid actor) =>
        ToWorkspaceFormSummary(form, actor, canManage: false) with
        {
            CanPublishFirstVersion = form.VersionNo == 1,
            CanEditPublishedMetadata = form.VersionNo > 1,
            CanManageOwnPublication = form.VersionNo > 1,
            CanChangeWorkspaceSharing = true
        };

    private async Task<Result<AqManagementPage<AqFormSummary>>> ListOwnWorkspaceFormsAsync(
        Guid actor, Guid workspaceId, string? cursor, int pageSize, CancellationToken token,
        string? search, string? state, string? sort, string? reception)
    {
        if (!await HasOwnWorkspaceAuthoringAsync(actor, workspaceId, token))
            return NotFound<AqManagementPage<AqFormSummary>>();
        var query = search?.Trim().ToLowerInvariant() ?? string.Empty;
        if (query.Length > 100 || state is not (null or "draft" or "published" or "archived") ||
            sort is not (null or "title-asc" or "title-desc" or "recently-edited") ||
            reception is not (null or "awaitingLink" or "open" or "manualStop" or "notStarted" or "windowExpired"))
            return Invalid<AqManagementPage<AqFormSummary>>("Use at most 100 search characters and supported catalogue filters.");
        // Archive/history and response metadata remain independently authorized.
        if (state == "archived")
            return NotFound<AqManagementPage<AqFormSummary>>();

        var tenantId = currentTenant.TenantId;
        var now = clock.UtcNow;
        Expression<Func<FormDefinition, bool>> filter = form =>
            form.TenantId == tenantId && form.WorkspaceId == workspaceId &&
            form.GroupId == null && form.ProjectId == null && form.CreatedByUserId == actor &&
            form.Purpose == FormPurpose.Survey && form.DeletedAt == null && form.Status != FormStatus.Archived &&
            (state != "published" || form.VersionNo > 1) && (state != "draft" || form.VersionNo == 1) &&
            (query.Length == 0 || form.Title.ToLower().Contains(query) ||
                (form.Description != null && form.Description.ToLower().Contains(query)));
        // Owner-only cursors can never be substituted for full-catalogue or
        // another author's cursors, even after an authority transition.
        var cursorContext = $"workspace-surveys-own-only:{actor:D}:{state}:{sort}:{reception}:{query}";
        var page = await PageAsync<FormDefinition, AqFormSummary>(
            (after, take, ct) => store.PageWorkspaceFormsAsync(filter, after, take, sort, reception, now, ct),
            workspaceId, cursor, pageSize, form => ToOwnWorkspaceFormSummary(form, actor),
            token, cursorContext);
        if (!page.IsSuccess)
            return page;
        if (!await HasOwnWorkspaceAuthoringAsync(actor, workspaceId, token))
            return NotFound<AqManagementPage<AqFormSummary>>();
        if (page.Value!.Items.Count == 0)
            return page;

        var ids = page.Value.Items.Select(row => row.Id).ToArray();
        var lastEdits = await store.ReadWorkspaceFormLastEditsAsync(ids, token);
        var states = (await store.ReadWorkspacePublicationStatesAsync(ids, now, token)).ToDictionary(row => row.FormId);
        if (!await HasOwnWorkspaceAuthoringAsync(actor, workspaceId, token))
            return NotFound<AqManagementPage<AqFormSummary>>();

        return Success(page.Value with
        {
            Items = page.Value.Items.Select(row =>
            {
                var publication = states.GetValueOrDefault(row.Id);
                return row with
                {
                    LastEditedAtUtc = lastEdits.TryGetValue(row.Id, out var editedAt) ? editedAt.ToUniversalTime() : null,
                    WorkspacePublicationState = publication is null ? null : publication.HasActivePublicCode
                        ? Wire(publication.Reception) : "awaitingLink",
                };
            }).ToArray()
        });
    }
}
