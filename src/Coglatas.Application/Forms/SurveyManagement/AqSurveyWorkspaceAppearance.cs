using System.Text.Json;
using Coglatas.Application.Common;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;

namespace Coglatas.Application.Forms.SurveyManagement;

public sealed record AqWorkspaceAppearance(long Revision, IReadOnlyDictionary<string, string> Overrides,
    IReadOnlyDictionary<string, string> Tokens, IReadOnlyDictionary<string, string> Sources, IReadOnlyList<string> ContrastIssues);

public sealed partial class AqSurveyManagementService
{
    public async Task<Result<AqWorkspaceAppearance>> ReadWorkspaceAppearanceAsync(Guid workspaceId, CancellationToken token)
    {
        var scope = await RequireWorkspaceAppearanceManagerAsync(workspaceId, token);
        if (!scope.IsSuccess)
            return Failure<AqWorkspaceAppearance>(scope.ErrorDetail!);

        var saved = await FindWorkspaceAppearanceAsync(workspaceId, token);
        return TryReadAppearanceOverrides(saved?.TokensJson, out var overrides) &&
               TryReadAppearanceLayer(overrides, out var layer, out _)
            ? Success(WorkspaceAppearance(saved?.Revision ?? 0, overrides, layer))
            : Conflict<AqWorkspaceAppearance>("The Workspace appearance could not be read.");
    }

    public Task<Result<AqWorkspaceAppearance>> WriteWorkspaceAppearanceAsync(
        Guid workspaceId, AqAppearanceOverridesWrite request, CancellationToken token) =>
        store.WriteAsync(async cancellationToken =>
        {
            var scope = await RequireWorkspaceAppearanceManagerAsync(workspaceId, cancellationToken);
            if (!scope.IsSuccess)
                return Failure<AqWorkspaceAppearance>(scope.ErrorDetail!);

            var owner = scope.Value;
            var saved = await FindWorkspaceAppearanceAsync(workspaceId, cancellationToken);
            var revision = saved?.Revision ?? 0;
            if (request.ExpectedRevision != revision)
                return Failure<AqWorkspaceAppearance>(new("RowVersionConflict", "Reload the current Workspace appearance before saving."));
            if (request.Overrides is null || !TryReadAppearanceLayer(request.Overrides, out var layer, out var normalized))
                return Invalid<AqWorkspaceAppearance>("Supply supported survey appearance overrides.");

            var json = JsonSerializer.Serialize(normalized);
            if (json == (saved?.TokensJson ?? "{}"))
                return Success(WorkspaceAppearance(revision, normalized, layer));

            if (saved is null)
            {
                saved = SurveyWorkspaceAppearance.Create(owner.Workspace);
                store.Add(saved);
            }
            saved.Replace(json);
            await AuditAsync(owner.Actor, "aq.workspace.appearance.update", workspaceId, cancellationToken);
            return Success(WorkspaceAppearance(saved.Revision, normalized, layer));
        }, token);

    private async Task<Result<(Guid Actor, Workspace Workspace)>> RequireWorkspaceAppearanceManagerAsync(
        Guid workspaceId, CancellationToken token)
    {
        if (!currentUser.IsAuthenticated || currentUser.UserId is not { } actor)
            return Failure<(Guid, Workspace)>(new("AuthenticationRequired", "Sign in to continue."));
        if (workspaceId == Guid.Empty || currentTenant is not { IsAvailable: true, IsPlatformScope: false })
            return NotFound<(Guid, Workspace)>();

        var workspace = await store.FindAsync<Workspace>(candidate => candidate.Id == workspaceId &&
            candidate.DeletedAt == null && candidate.Status == WorkspaceStatus.Active, token);
        if (workspace is null || !await workspaces.CanManageWorkspace(actor, workspaceId, token) ||
            !await HasAsync(actor, workspaceId, Manage, token))
            return NotFound<(Guid, Workspace)>();

        return Success((actor, workspace));
    }

    private Task<SurveyWorkspaceAppearance?> FindWorkspaceAppearanceAsync(Guid workspaceId, CancellationToken token) =>
        store.FindAsync<SurveyWorkspaceAppearance>(settings => settings.WorkspaceId == workspaceId, token);

    private async Task<FormDesignLayer?> ReadWorkspaceFormAppearanceLayerAsync(Guid workspaceId, CancellationToken token)
    {
        var saved = await FindWorkspaceAppearanceAsync(workspaceId, token);
        return TryReadAppearanceOverrides(saved?.TokensJson, out var overrides) &&
            TryReadAppearanceLayer(overrides, out var layer, out _) ? layer : null;
    }

    private async Task<Result<WorkspaceFormAppearance?>> PinWorkspaceFormAppearanceAsync(
        FormDefinition form, SurveyQuestionDraft? draft, CancellationToken token)
    {
        if (form.WorkspaceId is not { } workspaceId)
            return Success<WorkspaceFormAppearance?>(null);

        var preset = draft?.ReadPublicThemePreset();
        var custom = draft?.ReadCustomTheme();
        var selection = custom?.AsLayer() ?? (preset is { } chosen ? FormDesignSnapshot.Preset(chosen) : null);
        var inherited = selection is null ? await ReadWorkspaceFormAppearanceLayerAsync(workspaceId, token) : null;
        if (selection is null && inherited is null)
            return Conflict<WorkspaceFormAppearance?>("The inherited Workspace appearance could not be read.");

        var preview = FormDesignSnapshot.Preview(null, inherited, null, selection);
        if (preview.ContrastIssues.Count != 0)
            return Failure<WorkspaceFormAppearance?>(new("ValidationFailed",
                "Choose an appearance with sufficient contrast before publishing.", Target: "appearance"));

        return Success<WorkspaceFormAppearance?>(new WorkspaceFormAppearance(preview.Theme, preset, custom is not null));
    }

    private static AqWorkspaceAppearance WorkspaceAppearance(long revision, IReadOnlyDictionary<string, string> overrides, FormDesignLayer layer)
    {
        var preview = FormDesignSnapshot.Preview(null, layer, null, null);
        return new AqWorkspaceAppearance(revision, overrides, ToAppearanceTokens(preview.Theme),
            ToAppearanceSources(preview), ToAppearanceContrastIssues(preview));
    }
}
