using System.Linq.Expressions;
using Coglatas.Application.Common;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;

namespace Coglatas.Application.Forms.SurveyManagement;

public sealed record AqTemplatePublishRequest(
    long ExpectedRevision, AqFormCopySource? Source, string Title, AqFormOwnerRequest? Owner = null);
public sealed record AqTemplateRetireRequest(long ExpectedRevision);
public sealed record AqTemplateUseRequest(Guid TemplateId, Guid TemplateVersionId, Guid IntentId);
public sealed record AqTemplateSummary(Guid Id, string Scope, string Title, long Revision, Guid VersionId);
public sealed record AqTemplateVersionSummary(Guid Id, string Title, long VersionNo);
public sealed record AqTemplateVersionPreview(Guid Id, string Title, long VersionNo, IReadOnlyList<AqFormField> Fields);

public sealed partial class AqSurveyManagementService
{
    public async Task<Result<AqManagementPage<AqTemplateSummary>>> ListTemplatesAsync(
        AqFormOwnerRequest owner, string? cursor, int pageSize, CancellationToken token, string? search = null,
        string? sort = null)
    {
        var allLibraries = owner.ScopeType == "all";
        var authorizationOwner = allLibraries ? owner with { ScopeType = "workspace" } : owner;
        var authorization = await AuthorizeTemplateScopeAsync(authorizationOwner, write: false, token);
        if (!authorization.IsSuccess)
            return Failure<AqManagementPage<AqTemplateSummary>>(authorization.ErrorDetail!);

        var query = search?.Trim().ToLowerInvariant() ?? string.Empty;
        if (query.Length > 100)
            return Invalid<AqManagementPage<AqTemplateSummary>>("Use at most 100 characters to search template titles.");
        if (sort is not (null or "title-asc" or "title-desc"))
            return Invalid<AqManagementPage<AqTemplateSummary>>("Choose a supported template title order.");

        var actorId = currentUser.UserId!.Value;
        var tenantId = currentTenant.TenantId;
        var cursorContext = allLibraries ? $"survey-templates-all:{actorId:D}" : $"survey-templates-{owner.ScopeType}";
        if (sort is not null)
            cursorContext = $"template-title-order:{sort}:{cursorContext}";
        if (query.Length != 0)
            cursorContext += $":{query}";

        Expression<Func<SurveyTemplate, bool>> filter = row =>
            row.RetiredAtUtc == null && (query.Length == 0 || row.Title.ToLower().Contains(query))
            && (allLibraries
                ? (row.Scope == SurveyTemplateScope.Workspace && row.ScopeId == owner.ScopeId) ||
                  (row.Scope == SurveyTemplateScope.Personal && row.ScopeId == actorId) ||
                  (row.Scope == SurveyTemplateScope.Tenant && row.ScopeId == tenantId)
                : row.Scope == authorization.Value && row.ScopeId == owner.ScopeId);
        var page = await PageAsync<SurveyTemplate, AqTemplateSummary>(
            (after, take, cancellation) => sort is null
                ? store.PageAsync(filter, after, take, cancellation)
                : store.PageTemplatesByTitleAsync(filter, after, take, sort == "title-desc", cancellation),
            owner.ScopeId, cursor, pageSize, ToTemplateSummary, token, cursorContext);
        if (!page.IsSuccess)
            return page;

        var current = await AuthorizeTemplateScopeAsync(authorizationOwner, write: false, token);
        return current.IsSuccess ? page : Failure<AqManagementPage<AqTemplateSummary>>(current.ErrorDetail!);
    }

    public async Task<Result<AqManagementPage<AqTemplateVersionSummary>>> ListTemplateVersionsAsync(
        Guid templateId, string? cursor, int pageSize, CancellationToken token)
    {
        var template = await store.FindAsync<SurveyTemplate>(row => row.Id == templateId && row.RetiredAtUtc == null, token);
        if (template is null)
            return NotFound<AqManagementPage<AqTemplateVersionSummary>>();
        var auth = await AuthorizeTemplateScopeAsync(new(Wire(template.Scope), template.ScopeId), write: false, token);
        if (!auth.IsSuccess)
            return Failure<AqManagementPage<AqTemplateVersionSummary>>(auth.ErrorDetail!);

        return await PageAsync<SurveyTemplateVersion, AqTemplateVersionSummary>(
            row => row.TemplateId == template.Id, template.Id, cursor, pageSize,
            row => new(row.Id, row.Title, row.Number), token, "survey-template-versions");
    }

    public async Task<Result<AqTemplateVersionPreview>> ReadTemplatePreviewAsync(Guid templateId, Guid versionId,
        CancellationToken token)
    {
        var result = await RequireTemplateVersionAsync(templateId, versionId, token);
        if (!result.IsSuccess)
            return Failure<AqTemplateVersionPreview>(result.ErrorDetail!);
        var version = result.Value!;
        return Success(new AqTemplateVersionPreview(version.Id, version.Title, version.Number,
            version.ReadFields().Select(field => new AqFormField(field.FieldKey, field.Label, Wire(field.Type),
                field.Required, field.Options, field.Constraints)).ToArray()));
    }

    public Task<Result<AqTemplateSummary>> PublishTemplateAsync(
        Guid? templateId, AqTemplatePublishRequest request, CancellationToken token) =>
        store.WriteAsync(async ct =>
        {
            if (request.Source is not { FormId: var sourceId, VersionId: var sourceVersionId } ||
                sourceId == Guid.Empty || sourceVersionId == Guid.Empty ||
                string.IsNullOrWhiteSpace(request.Title) || request.Title.Length > 200)
                return Invalid<AqTemplateSummary>("Supply a template title and an existing published survey version.");

            var template = templateId is { } id
                ? await store.FindAsync<SurveyTemplate>(row => row.Id == id && row.RetiredAtUtc == null, ct)
                : null;
            if (templateId is not null && template is null)
                return NotFound<AqTemplateSummary>();
            var owner = template is null ? request.Owner : new AqFormOwnerRequest(Wire(template.Scope), template.ScopeId);
            if (owner is null || (template is not null && request.Owner is not null))
                return Invalid<AqTemplateSummary>("Supply the owning scope at template creation.");
            var auth = await AuthorizeTemplateScopeAsync(owner, write: true, ct);
            if (!auth.IsSuccess)
                return Failure<AqTemplateSummary>(auth.ErrorDetail!);
            if ((template?.Revision ?? 0) != request.ExpectedRevision)
                return Failure<AqTemplateSummary>(new("RowVersionConflict", "Reload the template version before publishing."));

            var source = await RequireFormAsync(sourceId, ct);
            if (!source.IsSuccess)
                return Failure<AqTemplateSummary>(source.ErrorDetail!);
            var version = await store.FindCommonVersionAsync(sourceId, sourceVersionId, ct);
            if (version is null)
                return NotFound<AqTemplateSummary>();
            if (version.Fields.Count == 0)
                return Invalid<AqTemplateSummary>("The source survey version must contain a question.");

            var existing = template is not null;
            template ??= SurveyTemplate.Create(currentTenant.TenantId, auth.Value, owner.ScopeId);
            var published = template.Publish(request.ExpectedRevision, version, request.Title, clock.UtcNow);
            if (!existing)
                store.Add(template);
            store.Add(published);
            await AuditAsync(currentUser.UserId!.Value, "aq.template.publish", template.Id, ct,
                new Dictionary<string, object?> { ["versionId"] = published.Id, ["revision"] = published.Number });
            return Success(ToTemplateSummary(template));
        }, token);

    public Task<Result<AqTemplateSummary>> RetireTemplateAsync(Guid templateId, AqTemplateRetireRequest request, CancellationToken token) =>
        store.WriteAsync(async ct =>
        {
            var template = await store.FindAsync<SurveyTemplate>(row => row.Id == templateId && row.RetiredAtUtc == null, ct);
            if (template is null)
                return NotFound<AqTemplateSummary>();
            var auth = await AuthorizeTemplateScopeAsync(new(Wire(template.Scope), template.ScopeId), write: true, ct);
            if (!auth.IsSuccess)
                return Failure<AqTemplateSummary>(auth.ErrorDetail!);
            if (request.ExpectedRevision != template.Revision)
                return Failure<AqTemplateSummary>(new("RowVersionConflict", "Reload the template version before retiring it."));

            template.Retire(request.ExpectedRevision, clock.UtcNow);
            await AuditAsync(currentUser.UserId!.Value, "aq.template.retire", template.Id, ct);
            return Success(ToTemplateSummary(template));
        }, token);

    private async Task<Result<SurveyTemplateVersion>> RequireTemplateVersionAsync(AqTemplateUseRequest request,
        CancellationToken token)
    {
        if (request.IntentId == Guid.Empty || request.TemplateId == Guid.Empty || request.TemplateVersionId == Guid.Empty)
            return Invalid<SurveyTemplateVersion>("Supply a template version and a unique creation intent.");
        return await RequireTemplateVersionAsync(request.TemplateId, request.TemplateVersionId, token);
    }

    private async Task<Result<SurveyTemplateVersion>> RequireTemplateVersionAsync(Guid templateId, Guid versionId,
        CancellationToken token)
    {
        var template = await store.FindAsync<SurveyTemplate>(row => row.Id == templateId && row.RetiredAtUtc == null, token);
        if (template is null)
            return NotFound<SurveyTemplateVersion>();
        var auth = await AuthorizeTemplateScopeAsync(new(Wire(template.Scope), template.ScopeId), write: false, token);
        if (!auth.IsSuccess)
            return Failure<SurveyTemplateVersion>(auth.ErrorDetail!);

        var version = await store.FindAsync<SurveyTemplateVersion>(row => row.Id == versionId
            && row.TemplateId == template.Id, token);
        return version is null ? NotFound<SurveyTemplateVersion>() : Success(version);
    }

    private async Task<Result<SurveyTemplateScope>> AuthorizeTemplateScopeAsync(AqFormOwnerRequest owner, bool write,
        CancellationToken token)
    {
        if (!currentUser.IsAuthenticated || currentUser.UserId is not { } actor)
            return Failure<SurveyTemplateScope>(new("AuthenticationRequired", "Sign in to continue."));
        if (!TryWireEnum(owner.ScopeType, out SurveyTemplateScope scope) || owner.ScopeId == Guid.Empty)
            return Invalid<SurveyTemplateScope>("Supply a personal, Workspace or Tenant scope.");
        if (currentTenant is not { IsAvailable: true, IsPlatformScope: false })
            return NotFound<SurveyTemplateScope>();
        var membership = await store.FindAsync<TenantUser>(row => row.UserId == actor && row.Status == TenantUserStatus.Active, token);
        if (membership is null)
            return NotFound<SurveyTemplateScope>();

        var allowed = scope switch
        {
            SurveyTemplateScope.Personal => owner.ScopeId == actor,
            SurveyTemplateScope.Workspace => await forms.CanCreateForm(actor, owner.ScopeId, null, null, token)
                && await HasAsync(actor, owner.ScopeId, write ? Manage : EditQuestions, token),
            SurveyTemplateScope.Tenant => owner.ScopeId == currentTenant.TenantId
                && (!write || membership.Role is TenantUserRole.Owner or TenantUserRole.Admin),
            _ => false,
        };
        return allowed ? Success(scope) : NotFound<SurveyTemplateScope>();
    }

    private static AqTemplateSummary ToTemplateSummary(SurveyTemplate template) =>
        new(template.Id, Wire(template.Scope), template.Title, template.Revision, template.PublishedVersionId);
}
