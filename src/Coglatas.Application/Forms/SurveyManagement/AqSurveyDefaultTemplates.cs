using System.Security.Cryptography;
using System.Text.Json;
using Coglatas.Application.Common;
using Coglatas.Domain.Entities;

namespace Coglatas.Application.Forms.SurveyManagement;

public sealed record AqDefaultTemplateUpdateRequest(
    long ExpectedRevision, string Mode, Guid? TemplateId = null, Guid? TemplateVersionId = null);

public sealed record AqEffectiveDefaultTemplate(
    string Mode, string? Scope, Guid? TemplateId, Guid? TemplateVersionId, string? TemplateTitle,
    string? TemplateVersionTitle, long? TemplateVersionNumber, bool Available);

public sealed record AqDefaultTemplateSettings(
    string Mode, long Revision, Guid? TemplateId, Guid? TemplateVersionId, string? TemplateTitle,
    string? TemplateVersionTitle, long? TemplateVersionNumber, bool Available, AqEffectiveDefaultTemplate Effective);

public sealed partial class AqSurveyManagementService
{
    public async Task<Result<AqDefaultTemplateSettings>> GetDefaultTemplateSettingsAsync(
        AqFormOwnerRequest scope, CancellationToken token)
    {
        var authorization = await AuthorizeDefaultTemplateManagementAsync(scope, token);
        if (!authorization.IsSuccess)
            return Failure<AqDefaultTemplateSettings>(authorization.ErrorDetail!);

        var workspaceId = authorization.Value == SurveyTemplateScope.Workspace ? scope.ScopeId : (Guid?)null;
        var configured = await FindDefaultTemplatePolicyAsync(workspaceId, token);
        return Success(await ProjectDefaultTemplateSettingsAsync(workspaceId, configured, token));
    }

    public Task<Result<AqDefaultTemplateSettings>> UpdateDefaultTemplateSettingsAsync(
        AqFormOwnerRequest scope, AqDefaultTemplateUpdateRequest request, CancellationToken token) =>
        store.WriteAsync(async ct =>
        {
            var authorization = await AuthorizeDefaultTemplateManagementAsync(scope, ct);
            if (!authorization.IsSuccess)
                return Failure<AqDefaultTemplateSettings>(authorization.ErrorDetail!);

            var workspaceId = authorization.Value == SurveyTemplateScope.Workspace ? scope.ScopeId : (Guid?)null;
            if (!TryWireEnum(request.Mode, out SurveyDefaultTemplateMode mode) || !Enum.IsDefined(mode) ||
                (mode == SurveyDefaultTemplateMode.Inherit && workspaceId is null) || request.ExpectedRevision < 0)
                return Invalid<AqDefaultTemplateSettings>("Choose a supported Survey template policy mode and revision.");

            var requiresVersion = mode is SurveyDefaultTemplateMode.Default or SurveyDefaultTemplateMode.Required;
            if (requiresVersion
                ? request.TemplateId is null || request.TemplateId == Guid.Empty ||
                    request.TemplateVersionId is null || request.TemplateVersionId == Guid.Empty
                : request.TemplateId is not null || request.TemplateVersionId is not null)
                return Invalid<AqDefaultTemplateSettings>("Supply a published template version only for Default or Required.");

            var policy = await FindDefaultTemplatePolicyAsync(workspaceId, ct);
            if ((policy?.Revision ?? 0) != request.ExpectedRevision)
                return Failure<AqDefaultTemplateSettings>(new("RowVersionConflict",
                    "Reload the default Survey template settings before saving."));

            var pinned = requiresVersion
                ? await ReadProvisioningTemplateAsync(workspaceId, request.TemplateId!.Value,
                    request.TemplateVersionId!.Value, ct)
                : null;
            if (requiresVersion && pinned is null)
                return DefaultTemplateUnavailable<AqDefaultTemplateSettings>();

            if (policy is null)
            {
                policy = SurveyDefaultTemplatePolicy.Create(currentTenant.TenantId, workspaceId);
                store.Add(policy);
            }
            policy.Update(request.ExpectedRevision, mode, pinned?.Version);
            await AuditAsync(currentUser.UserId!.Value, "aq.template.default.update", scope.ScopeId, ct,
                new Dictionary<string, object?>
                {
                    ["scope"] = scope.ScopeType, ["revision"] = policy.Revision, ["mode"] = Wire(policy.Mode),
                    ["templateId"] = policy.TemplateId, ["templateVersionId"] = policy.TemplateVersionId
                });
            return Success(await ProjectDefaultTemplateSettingsAsync(workspaceId, policy, ct));
        }, token);

    private async Task<Result<SurveyTemplateScope>> AuthorizeDefaultTemplateManagementAsync(
        AqFormOwnerRequest scope, CancellationToken token)
    {
        if (scope.ScopeType is not ("tenant" or "workspace"))
            return Invalid<SurveyTemplateScope>("Supply a Tenant or Workspace scope.");
        return await AuthorizeTemplateScopeAsync(scope, write: true, token);
    }

    private Task<SurveyDefaultTemplatePolicy?> FindDefaultTemplatePolicyAsync(Guid? workspaceId,
        CancellationToken token) =>
        store.FindAsync<SurveyDefaultTemplatePolicy>(row => row.WorkspaceId == workspaceId, token);

    private async Task<ResolvedDefaultTemplate> ResolveDefaultTemplateAsync(Guid workspaceId,
        CancellationToken token)
    {
        var tenant = await FindDefaultTemplatePolicyAsync(null, token);
        if (tenant?.Mode == SurveyDefaultTemplateMode.Required)
            return await ResolvePolicyAsync(tenant, token);
        var workspace = await FindDefaultTemplatePolicyAsync(workspaceId, token);
        return await ResolvePolicyAsync(SelectDefaultTemplatePolicy(tenant, workspace), token);
    }

    private static SurveyDefaultTemplatePolicy? SelectDefaultTemplatePolicy(
        SurveyDefaultTemplatePolicy? tenant, SurveyDefaultTemplatePolicy? workspace) =>
        tenant?.Mode == SurveyDefaultTemplateMode.Required ? tenant
        : workspace is not null && workspace.Mode != SurveyDefaultTemplateMode.Inherit ? workspace : tenant;

    private async Task<AqDefaultTemplateSettings> ProjectDefaultTemplateSettingsAsync(Guid? workspaceId,
        SurveyDefaultTemplatePolicy? configured, CancellationToken token)
    {
        var resolvedConfigured = await ResolvePolicyAsync(configured, token);
        var tenant = workspaceId is null ? configured : await FindDefaultTemplatePolicyAsync(null, token);
        var selected = SelectDefaultTemplatePolicy(tenant, workspaceId is null ? null : configured);
        var effective = selected == configured ? resolvedConfigured : await ResolvePolicyAsync(selected, token);
        return new AqDefaultTemplateSettings(
            Wire(configured?.Mode ?? (workspaceId is null ? SurveyDefaultTemplateMode.Disabled : SurveyDefaultTemplateMode.Inherit)),
            configured?.Revision ?? 0, configured?.TemplateId, configured?.TemplateVersionId,
            resolvedConfigured.Template?.Template.Title, resolvedConfigured.Template?.Version.Title,
            resolvedConfigured.Template?.Version.Number, resolvedConfigured.Available,
            new AqEffectiveDefaultTemplate(Wire(effective.Mode), effective.Policy is null ? null
                : effective.Policy.WorkspaceId is null ? "tenant" : "workspace",
                effective.Policy?.TemplateId, effective.Policy?.TemplateVersionId,
                effective.Template?.Template.Title, effective.Template?.Version.Title,
                effective.Template?.Version.Number, effective.Available));
    }

    private async Task<ResolvedDefaultTemplate> ResolvePolicyAsync(SurveyDefaultTemplatePolicy? policy,
        CancellationToken token)
    {
        var template = policy is { TemplateId: { } templateId, TemplateVersionId: { } versionId }
            ? await ReadProvisioningTemplateAsync(policy.WorkspaceId, templateId, versionId, token)
            : null;
        return new ResolvedDefaultTemplate(policy, template);
    }

    private async Task<ProvisioningTemplate?> ReadProvisioningTemplateAsync(Guid? workspaceId, Guid templateId,
        Guid versionId, CancellationToken token)
    {
        var tenantId = currentTenant.TenantId;
        // This path is invoked only for a manager's pin or a persisted policy within the current Tenant.
        // It never substitutes for the requested-template authorization path or grants library access.
        var template = await store.FindAsync<SurveyTemplate>(row => row.TenantId == tenantId &&
            row.Id == templateId && row.RetiredAtUtc == null &&
            ((row.Scope == SurveyTemplateScope.Tenant && row.ScopeId == tenantId) ||
             (row.Scope == SurveyTemplateScope.Workspace && row.ScopeId == workspaceId)), token);
        if (template is null)
            return null;

        var version = await store.FindAsync<SurveyTemplateVersion>(row => row.TenantId == tenantId && row.Id == versionId &&
            row.TemplateId == template.Id, token);
        if (version is null)
            return null;

        try
        {
            var fields = version.ReadFields();
            return fields.Count == 0 ? null : new ProvisioningTemplate(template, version, fields);
        }
        catch (Exception exception) when (exception is JsonException or InvalidOperationException)
        {
            return null;
        }
    }

    private async Task<AqWorkspaceSurveyAccess> WithDefaultTemplateAccessAsync(AqWorkspaceSurveyAccess access,
        Guid workspaceId, CancellationToken token)
    {
        if (!access.CanOpenCatalogue)
            return access;
        var resolved = await ResolveDefaultTemplateAsync(workspaceId, token);
        if (resolved.Policy is null)
            return access;
        return access with
        {
            DefaultTemplateMode = Wire(resolved.Mode), DefaultTemplateAvailable = resolved.Available,
            CanSkipDefaultTemplate = !access.OnlyOwnAuthoring && resolved.Available &&
                resolved.Mode == SurveyDefaultTemplateMode.Default
        };
    }

    private static Result<T> DefaultTemplateUnavailable<T>() => Failure<T>(new("DefaultTemplateUnavailable",
        "The configured Survey template is unavailable. Ask a template manager to update the setting."));

    private static string SurveyCreationRequestDigest(AqCreateFormRequest request) =>
        Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(new
        {
            request.Owner, request.Purpose, request.Title, request.Description, request.SkipDefaultTemplate
        })));

    private async Task<Result<AqFormCreated>?> ReplaySurveyCreationAsync(Guid actor, Guid intentId,
        string requestDigest, CancellationToken token)
    {
        var prior = await store.FindAsync<SurveyCreationIntent>(row => row.TenantId == currentTenant.TenantId &&
            row.ActorId == actor &&
            row.IntentId == intentId, token);
        if (prior is null)
        {
            return await store.FindAsync<SurveyTemplateInstantiation>(row => row.ActorId == actor &&
                row.IntentId == intentId, token) is null
                ? null : Conflict<AqFormCreated>("The survey creation intent was already used.");
        }
        if (!string.Equals(prior.RequestDigest, requestDigest, StringComparison.Ordinal))
            return Conflict<AqFormCreated>("The survey creation intent was already used.");
        var existing = await store.FindAsync<FormDefinition>(row => row.Id == prior.FormId &&
            row.CreatedByUserId == actor && row.DeletedAt == null, token);
        return existing is null
            ? Conflict<AqFormCreated>("The survey creation intent was already used.")
            : Success(new AqFormCreated(existing.Id, "draft", 1));
    }

    private sealed record ProvisioningTemplate(SurveyTemplate Template, SurveyTemplateVersion Version,
        IReadOnlyList<SurveyField> Fields);

    private sealed record ResolvedDefaultTemplate(SurveyDefaultTemplatePolicy? Policy, ProvisioningTemplate? Template)
    {
        public SurveyDefaultTemplateMode Mode => Policy?.Mode ?? SurveyDefaultTemplateMode.Disabled;
        public bool Available => Template is not null || Mode is SurveyDefaultTemplateMode.Disabled or SurveyDefaultTemplateMode.Inherit;
    }
}
