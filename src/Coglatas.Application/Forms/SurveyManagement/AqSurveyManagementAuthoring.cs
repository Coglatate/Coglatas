using System.Globalization;
using System.Linq.Expressions;
using System.Text.Json;
using Coglatas.Application.Common;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Application.Files;

namespace Coglatas.Application.Forms.SurveyManagement;

public sealed partial class AqSurveyManagementService
{
    public async Task<Result<AqProjectEventCreationAccess>> GetProjectEventCreationAccessAsync(
        Guid workspaceId, Guid projectId, CancellationToken token)
    {
        if (!currentUser.IsAuthenticated || currentUser.UserId is not { } actor)
            return Failure<AqProjectEventCreationAccess>(new("AuthenticationRequired", "Sign in to continue."));
        return Success(new AqProjectEventCreationAccess(
            await eventAuthorization.CanCreateProjectEventAsync(actor, workspaceId, projectId, token)));
    }

    public async Task<Result<AqWorkspaceSurveyAccess>> GetWorkspaceSurveyAccessAsync(
        Guid workspaceId, CancellationToken token, bool templateManagement = false)
    {
        if (!currentUser.IsAuthenticated || currentUser.UserId is not { } actor)
            return Failure<AqWorkspaceSurveyAccess>(new("AuthenticationRequired", "Sign in to continue."));

        // Navigation must reveal neither workspace existence nor which check denied access.
        if (!await CanOpenWorkspaceCatalogueAsync(actor, workspaceId, token))
        {
            var onlyOwnAuthoring = !templateManagement && await HasOwnWorkspaceAuthoringAsync(actor, workspaceId, token);
            return Success(await WithDefaultTemplateAccessAsync(
                new AqWorkspaceSurveyAccess(onlyOwnAuthoring, OnlyOwnAuthoring: onlyOwnAuthoring), workspaceId, token));
        }

        if (!templateManagement)
            return Success(await WithDefaultTemplateAccessAsync(new AqWorkspaceSurveyAccess(true), workspaceId, token));

        var canManageWorkspaceTemplates = await AuthorizeTemplateScopeAsync(new("workspace", workspaceId), write: true, token);
        var canManageTenantTemplates = await AuthorizeTemplateScopeAsync(new("tenant", currentTenant.TenantId), write: true, token);
        return Success(await WithDefaultTemplateAccessAsync(
            new AqWorkspaceSurveyAccess(true, canManageWorkspaceTemplates.IsSuccess, canManageTenantTemplates.IsSuccess),
            workspaceId, token));
    }

    private async Task<bool> CanOpenWorkspaceCatalogueAsync(Guid actor, Guid workspaceId, CancellationToken token) =>
        workspaceId != Guid.Empty && currentTenant is { IsAvailable: true, IsPlatformScope: false }
        && await forms.CanCreateForm(actor, workspaceId, null, null, token)
        && await HasAsync(actor, workspaceId, EditQuestions, token);

    public async Task<Result<AqManagementPage<AqFormSummary>>> ListWorkspaceFormsAsync(
        Guid workspaceId, string? cursor, int pageSize, CancellationToken token, string? search = null, string? state = null,
        bool createdByMe = false, string? sort = null, string? reception = null)
    {
        if (!currentUser.IsAuthenticated || currentUser.UserId is not { } actor)
            return Failure<AqManagementPage<AqFormSummary>>(new("AuthenticationRequired", "Sign in to continue."));
        if (!await CanOpenWorkspaceCatalogueAsync(actor, workspaceId, token))
            return await ListOwnWorkspaceFormsAsync(actor, workspaceId, cursor, pageSize, token,
                search, state, sort, reception);

        var query = search?.Trim().ToLowerInvariant() ?? string.Empty;
        if (query.Length > 100 || state is not (null or "draft" or "published" or "archived") ||
            state == "archived" && reception is not null ||
            sort is not (null or "title-asc" or "title-desc" or "recently-edited") ||
            reception is not (null or "awaitingLink" or "open" or "manualStop" or "notStarted" or "windowExpired"))
            return Invalid<AqManagementPage<AqFormSummary>>("Use at most 100 search characters and supported catalogue filters.");

        var canManage = await HasAsync(actor, workspaceId, Manage, token);
        if (reception is not null && !canManage)
            return NotFound<AqManagementPage<AqFormSummary>>();
        var now = clock.UtcNow;
        var cursorContext = createdByMe
            ? $"workspace-surveys-created-by-me:{actor:D}:{state}:{query}"
            : query.Length == 0 && state is null ? "workspace-surveys" : $"workspace-surveys:{state}:{query}";
        var (teacher, administrator) = await ReadWorkspaceSharingAudienceAsync(actor, workspaceId, token);
        Expression<Func<FormDefinition, bool>> filter =
            form => form.Purpose == FormPurpose.Survey && form.WorkspaceId == workspaceId && form.DeletedAt == null
                && (state == "archived" ? form.Status == FormStatus.Archived : form.Status != FormStatus.Archived)
                && (form.CreatedByUserId == actor || (!form.WorkspaceTeachersExcluded && !form.WorkspaceAdministratorsExcluded) ||
                    (teacher && !form.WorkspaceTeachersExcluded) || (administrator && !form.WorkspaceAdministratorsExcluded))
                && (!createdByMe || form.CreatedByUserId == actor)
                && (state != "published" || form.VersionNo > 1)
                && (state != "draft" || form.VersionNo == 1)
                && (query.Length == 0 || form.Title.ToLower().Contains(query)
                    || (form.Description != null && form.Description.ToLower().Contains(query)));
        if (reception is not null)
            cursorContext = $"reception-{reception}:{cursorContext}";
        if (sort is not null)
            cursorContext = $"{sort}:{cursorContext}";
        var canAuthorOwn = state != "archived" && await HasOwnWorkspaceAuthoringAsync(actor, workspaceId, token);
        var tenantId = currentTenant.TenantId;
        var page = await PageAsync<FormDefinition, AqFormSummary>(
            (after, take, ct) => store.PageWorkspaceFormsAsync(filter, after, take, sort, reception, now, ct),
            workspaceId, cursor, pageSize, form => !canManage && canAuthorOwn && IsCurrentOwnedWorkspaceSurvey(form, actor, tenantId)
                ? ToOwnWorkspaceFormSummary(form, actor)
                : ToWorkspaceFormSummary(form, actor, canManage) with
                {
                    CanChangeWorkspaceSharing = canAuthorOwn && IsCurrentOwnedWorkspaceSurvey(form, actor, tenantId)
                }, token, cursorContext);

        if (reception is not null && (!await CanOpenWorkspaceCatalogueAsync(actor, workspaceId, token) ||
            !await HasAsync(actor, workspaceId, Manage, token)))
            return NotFound<AqManagementPage<AqFormSummary>>();
        if (!page.IsSuccess || page.Value!.Items.Count == 0)
            return page;

        var lastEdits = await store.ReadWorkspaceFormLastEditsAsync(page.Value.Items.Select(row => row.Id).ToArray(), token);
        if (!await CanOpenWorkspaceCatalogueAsync(actor, workspaceId, token))
            return NotFound<AqManagementPage<AqFormSummary>>();
        page = Success(page.Value with { Items = page.Value.Items.Select(row => row with
        {
            LastEditedAtUtc = lastEdits.TryGetValue(row.Id, out var editedAt) ? editedAt.ToUniversalTime() : null,
        }).ToArray() });

        if (state == "archived")
        {
            if (!canManage)
                return page;
            var canReadArchivedResults = await HasAsync(actor, workspaceId, "feedback.read.managed", token);
            var archivedPublications = canReadArchivedResults
                ? (await store.ReadWorkspacePublicationStatesAsync(page.Value!.Items.Select(row => row.Id).ToArray(), now, token))
                    .Select(row => row.FormId).ToHashSet()
                : [];
            if (!await CanOpenWorkspaceCatalogueAsync(actor, workspaceId, token))
                return NotFound<AqManagementPage<AqFormSummary>>();
            var canReadHistory = await HasAsync(actor, workspaceId, Manage, token);
            canReadArchivedResults = canReadHistory && canReadArchivedResults &&
                await HasAsync(actor, workspaceId, "feedback.read.managed", token);
            return Success(page.Value! with
            {
                Items = page.Value!.Items.Select(row => row with
                {
                    CanReadHistory = canReadHistory,
                    LifecycleRevision = canReadHistory ? row.LifecycleRevision : null,
                    CanReadWorkspaceResponses = canReadArchivedResults && archivedPublications.Contains(row.Id) ? true : null,
                }).ToArray()
            });
        }
        if (!canManage || page.Value!.Items.All(row => row.State == "draft"))
            return page;

        var states = (await store.ReadWorkspacePublicationStatesAsync(
            page.Value.Items.Select(row => row.Id).ToArray(), now, token)).ToDictionary(row => row.FormId);
        var counts = states.Count > 0 && await HasAsync(actor, workspaceId, "feedback.read.managed", token)
            ? await store.ReadWorkspaceSubmittedResponseCountsAsync(workspaceId, states.Keys.ToArray(), token)
            : null;
        if (!await CanOpenWorkspaceCatalogueAsync(actor, workspaceId, token))
            return NotFound<AqManagementPage<AqFormSummary>>();
        if (!await HasAsync(actor, workspaceId, Manage, token))
            return reception is not null ? NotFound<AqManagementPage<AqFormSummary>>() : Success(page.Value with
            {
                Items = page.Value.Items.Select(row => row with
                {
                    CanPublishFirstVersion = false,
                    CanReadHistory = false,
                    CanEditPublishedMetadata = false,
                    LifecycleRevision = null,
                }).ToArray()
            });

        var canReadResponses = await HasAsync(actor, workspaceId, "feedback.read.managed", token);
        var items = page.Value.Items.Select(row =>
        {
            var publication = states.GetValueOrDefault(row.Id);
            return row with
            {
                WorkspacePublicationState = publication is null ? null : publication.HasActivePublicCode
                    ? Wire(publication.Reception) : "awaitingLink",
                CanReadWorkspaceResponses = canReadResponses && publication is not null,
                WorkspaceSubmittedResponseCount = canReadResponses && publication is not null
                    ? counts?.GetValueOrDefault(row.Id) : null,
            };
        }).ToArray();
        return Success(page.Value with { Items = items });
    }

    public async Task<Result<AqFormSummary>> ReadWorkspaceFormAsync(
        Guid workspaceId, Guid formId, CancellationToken token)
    {
        if (!currentUser.IsAuthenticated || currentUser.UserId is not { } actor)
            return Failure<AqFormSummary>(new("AuthenticationRequired", "Sign in to continue."));
        var fullCatalogue = await CanOpenWorkspaceCatalogueAsync(actor, workspaceId, token);
        if (!fullCatalogue && !await HasOwnWorkspaceAuthoringAsync(actor, workspaceId, token))
            return NotFound<AqFormSummary>();

        var form = await store.FindAsync<FormDefinition>(item => item.Id == formId &&
            item.WorkspaceId == workspaceId && item.Purpose == FormPurpose.Survey && item.DeletedAt == null &&
            item.Status != FormStatus.Archived, token);
        if (form is null || form.TenantId != currentTenant.TenantId ||
            (form is { GroupId: null, ProjectId: null } &&
                !await AllowsWorkspaceSurveyManagedAccessAsync(actor, workspaceId, formId, token)))
            return NotFound<AqFormSummary>();

        if (!fullCatalogue)
            return await HasOwnFormAuthoringAsync(actor, form, token)
                ? Success(ToOwnWorkspaceFormSummary(form, actor))
                : NotFound<AqFormSummary>();

        var canManage = await HasAsync(actor, workspaceId, Manage, token);
        var canChangeWorkspaceSharing = await HasOwnFormAuthoringAsync(actor, form, token);
        // Catalogue access does not imply management access. Preserve the
        // independently authorized owner-only publication capabilities.
        if (!canManage && canChangeWorkspaceSharing)
            return Success(ToOwnWorkspaceFormSummary(form, actor));

        return Success(ToWorkspaceFormSummary(form, actor, canManage) with
        {
            CanChangeWorkspaceSharing = canChangeWorkspaceSharing
        });
    }

    public async Task<Result<AqEventFormCatalogue>> ListFormsAsync(
        Guid eventId, string? cursor, int pageSize, CancellationToken cancellationToken, string? state = null,
        Guid? selectedFormId = null)
    {
        var archived = state == "archived";
        var result = await RequireEventAsync(eventId, Manage, cancellationToken, includeArchived: archived);
        if (!result.IsSuccess)
            return Failure<AqEventFormCatalogue>(result.ErrorDetail!);
        if (state is not (null or "active" or "archived"))
            return Invalid<AqEventFormCatalogue>("The form catalogue state is invalid.");

        var (actor, _, project) = result.Value!;
        var canEditQuestions = await HasAsync(actor, project.WorkspaceId, EditQuestions, cancellationToken);
        var canManageProjectForms = canEditQuestions &&
            await forms.CanCreateForm(actor, null, null, project.Id, cancellationToken);
        var canManageGroupForms = canEditQuestions && project.GroupId is { } groupId &&
            await forms.CanCreateForm(actor, null, groupId, null, cancellationToken);
        if (archived && !canManageProjectForms && !canManageGroupForms)
            return NotFound<AqEventFormCatalogue>();
        var (teacher, administrator) = await ReadWorkspaceSharingAudienceAsync(actor, project.WorkspaceId, cancellationToken);
        Expression<Func<FormDefinition, bool>> VisibleForms(Guid? selectedId = null) =>
            form => (selectedId == null || form.Id == selectedId) && form.Purpose == FormPurpose.Survey && form.DeletedAt == null &&
                (form.CreatedByUserId == actor || (!form.WorkspaceTeachersExcluded && !form.WorkspaceAdministratorsExcluded) ||
                    (teacher && !form.WorkspaceTeachersExcluded) || (administrator && !form.WorkspaceAdministratorsExcluded)) &&
                (archived ? form.Status == FormStatus.Archived &&
                    ((canManageProjectForms && form.ProjectId == project.Id) ||
                     (canManageGroupForms && form.GroupId == project.GroupId)) :
                    form.Status != FormStatus.Archived && (form.ProjectId == project.Id ||
                        form.WorkspaceId == project.WorkspaceId || project.GroupId != null && form.GroupId == project.GroupId));
        AqFormSummary Summarize(FormDefinition form) => ToFormSummary(form) with
        {
            LifecycleRevision = (canManageProjectForms && form.ProjectId == project.Id) ||
                (canManageGroupForms && form.GroupId == project.GroupId) ? FormLifecycleRevision(form) : null,
        };
        var page = await PageAsync(VisibleForms(), eventId, cursor,
            pageSize, Summarize, cancellationToken, archived ? "event-archived-forms" : "");
        if (!page.IsSuccess)
            return Failure<AqEventFormCatalogue>(page.ErrorDetail!);

        List<AqFormOwnerRequest> owners = [];
        if (!archived)
        {
            if (canManageProjectForms)
                owners.Add(new("project", project.Id));
            if (canManageGroupForms && project.GroupId is { } createGroupId)
                owners.Add(new("group", createGroupId));
        }
        var catalogue = page.Value!;
        var selected = !archived && string.IsNullOrEmpty(cursor) && selectedFormId is { } id &&
            catalogue.Items.All(form => form.Id != id)
            ? await store.FindAsync(VisibleForms(id), cancellationToken)
            : null;
        return Success(new AqEventFormCatalogue(catalogue.Items, catalogue.NextCursor, owners,
            selected is null ? null : Summarize(selected)));
    }

    public Task<Result<AqFormSummary>> UpdateWorkspaceSurveyMetadataAsync(
        Guid formId, AqUpdateWorkspaceSurveyMetadataRequest request, CancellationToken cancellationToken) =>
        store.WriteAsync(async token =>
        {
            var scoped = await RequireFormAsync(formId, token, allowOwnAuthor: true);
            if (!scoped.IsSuccess)
                return Failure<AqFormSummary>(scoped.ErrorDetail!);
            var form = scoped.Value!;
            if (form.WorkspaceId is not { } workspaceId)
                return NotFound<AqFormSummary>();

            if (form.VersionNo > 1 &&
                !await HasAsync(currentUser.UserId!.Value, workspaceId, Manage, token) &&
                !await HasOwnFormAuthoringAsync(currentUser.UserId!.Value, form, token))
                return NotFound<AqFormSummary>();

            if (string.IsNullOrWhiteSpace(request.Title) || request.Title.Length > 200 ||
                request.Description is { Length: > 4000 })
                return Invalid<AqFormSummary>("Supply a title of at most 200 characters and a description of at most 4000 characters.");

            var expectedVersion = request.ExpectedVersionNo ?? 1;
            var previousContent = form.ReadWorkspaceContentSettings();
            if (form.VersionNo != expectedVersion || form.Status != FormStatus.Draft ||
                form.Title != request.ExpectedTitle || form.Description != request.ExpectedDescription ||
                request.Confirmation is { } expected && form.WorkspaceConfirmationMessage != expected.ExpectedMessage ||
                request.ContentSettings is { } content && previousContent != content.Expected)
                return Conflict<AqFormSummary>("Reload the current survey before editing its details.");

            var title = request.Title.Trim();
            var description = string.IsNullOrWhiteSpace(request.Description) ? null : request.Description.Trim();
            var previousMessage = form.WorkspaceConfirmationMessage;
            if (request.Confirmation is not null || request.ContentSettings is not null)
            {
                var patch = new WorkspaceSurveyContentPatch(
                    expectedVersion,
                    request.Confirmation is { } confirmation ? new(confirmation.Message) : null,
                    request.ContentSettings is { } settings ? new(settings.Settings) : null);
                try
                {
                    form.UpdateWorkspaceSurveyContent(patch);
                }
                catch (ArgumentException exception) when (exception.ParamName == nameof(WorkspaceSurveyContentPatch.Confirmation))
                {
                    return Invalid<AqFormSummary>("The confirmation message must be plain text of at most 1000 characters.");
                }
                catch (ArgumentException exception) when (exception.ParamName == nameof(WorkspaceSurveyContentPatch.Localization))
                {
                    return Invalid<AqFormSummary>("Choose Japanese or English, with translations of at most 4000 characters.");
                }
            }
            var updatedContent = form.ReadWorkspaceContentSettings();
            if (title != form.Title || description != form.Description || previousMessage != form.WorkspaceConfirmationMessage ||
                previousContent != updatedContent)
            {
                form.UpdateMetadata(expectedVersion, title, description);
                await AuditAsync(currentUser.UserId!.Value, "aq.form.metadata.update", form.Id, token);
            }
            return Success(ToFormSummary(form) with
            {
                ConfirmationMessage = form.WorkspaceConfirmationMessage,
                ContentSettings = updatedContent
            });
        }, cancellationToken);

    public Task<Result<AqFormCreated>> CreateFormAsync(AqCreateFormRequest request, CancellationToken cancellationToken) =>
        store.WriteAsync(async token =>
        {
            if (!currentUser.IsAuthenticated || currentUser.UserId is not { } actor)
                return Failure<AqFormCreated>(new("AuthenticationRequired", "Sign in to continue."));
            if (currentTenant is not { IsAvailable: true, IsPlatformScope: false })
                return NotFound<AqFormCreated>();
            if (request.Owner is not { } owner || owner.ScopeId == Guid.Empty ||
                request.Purpose != "survey" || string.IsNullOrWhiteSpace(request.Title) || request.Title.Length > 200)
                return Invalid<AqFormCreated>("Supply a Survey purpose, title, and valid owning scope.");
            var workspaceId = owner.ScopeType == "workspace" ? (Guid?)owner.ScopeId : null;
            var groupId = owner.ScopeType == "group" ? (Guid?)owner.ScopeId : null;
            var projectId = owner.ScopeType == "project" ? (Guid?)owner.ScopeId : null;
            var parent = await ResolveFormWorkspaceAsync(workspaceId, groupId, projectId, token);
            if (parent is null)
                return NotFound<AqFormCreated>();
            var fullCreation = await forms.CanCreateForm(actor, workspaceId, groupId, projectId, token)
                && await HasAsync(actor, parent.Value, EditQuestions, token);
            if (!fullCreation)
            {
                // Own authoring admits only a new Workspace Survey. Any template is server-selected.
                if (workspaceId is not { } ownWorkspace || groupId is not null || projectId is not null ||
                    request.CopyFrom is not null || request.Template is not null ||
                    request.StandardTemplateVersion is not null || request.SkipDefaultTemplate ||
                    !await HasOwnWorkspaceAuthoringAsync(actor, ownWorkspace, token))
                    return NotFound<AqFormCreated>();
            }
            if (request.Description is { Length: > 4000 })
                return Invalid<AqFormCreated>("The survey description must be at most 4000 characters.");
            var hasExplicitSource = request.CopyFrom is not null || request.Template is not null ||
                request.StandardTemplateVersion is not null;
            if (request.CreationIntentId == Guid.Empty ||
                (hasExplicitSource && (request.CreationIntentId is not null || request.SkipDefaultTemplate)))
                return Invalid<AqFormCreated>("Use one Survey creation option and its applicable intent.");

            string? requestDigest = null;
            if (request.CreationIntentId is { } intent)
            {
                requestDigest = SurveyCreationRequestDigest(request);
                if (await ReplaySurveyCreationAsync(actor, intent, requestDigest, token) is { } replay)
                    return replay;
            }
            var description = request.Description;
            IReadOnlyList<SurveyField>? draftFields = null;
            SurveyTemplateVersion? templateVersion = null;
            Guid? templateIntentId = null;
            var createdAction = "aq.form.create";

            if (request.Template is { } selected)
            {
                if (request.CopyFrom is not null || request.StandardTemplateVersion is not null)
                    return Invalid<AqFormCreated>("Select a single source template or published survey version.");
                var version = await RequireTemplateVersionAsync(selected, token);
                if (!version.IsSuccess)
                    return Failure<AqFormCreated>(version.ErrorDetail!);
                templateVersion = version.Value!;
                templateIntentId = selected.IntentId;
                var prior = await store.FindAsync<SurveyTemplateInstantiation>(row =>
                    row.ActorId == actor && row.IntentId == selected.IntentId, token);
                if (await store.FindAsync<SurveyCreationIntent>(row => row.ActorId == actor &&
                        row.IntentId == selected.IntentId, token) is not null)
                    return Conflict<AqFormCreated>("The template creation intent was already used.");
                if (prior is not null)
                {
                    var existing = await store.FindAsync<FormDefinition>(row => row.Id == prior.FormId &&
                        row.DeletedAt == null, token);
                    return prior.TemplateVersionId == templateVersion.Id && existing is not null &&
                        existing.WorkspaceId == workspaceId && existing.GroupId == groupId && existing.ProjectId == projectId
                        && existing.Title == request.Title && existing.Description == request.Description
                        ? Success(new AqFormCreated(existing.Id, "draft", 1))
                        : Conflict<AqFormCreated>("The template creation intent was already used.");
                }
                draftFields = templateVersion.ReadFields();
                createdAction = "aq.form.template.instantiate";
            }
            var policy = await ResolveDefaultTemplateAsync(parent.Value, token);
            if (!policy.Available)
                return DefaultTemplateUnavailable<AqFormCreated>();
            if (policy.Mode == SurveyDefaultTemplateMode.Required && (hasExplicitSource || request.SkipDefaultTemplate))
                return Failure<AqFormCreated>(new("DefaultTemplateRequired",
                    "Create this Survey with the configured required template."));
            if (!hasExplicitSource && !request.SkipDefaultTemplate && policy.Template is { } provisioned)
            {
                templateVersion = provisioned.Version;
                draftFields = provisioned.Fields;
                templateIntentId = request.CreationIntentId ?? Guid.NewGuid();
                createdAction = "aq.form.template.instantiate";
            }
            if (request.StandardTemplateVersion is { } template)
            {
                if (request.CopyFrom is not null || template != "presentation-feedback-v1")
                    return Invalid<AqFormCreated>("Select one supported standard template version or one source form.");

                draftFields =
                [
                    new("takeaway", "発表で印象に残ったことは何ですか？", SurveyFieldType.Text, true, [],
                        new SurveyFieldConstraints(LabelTranslations: new SurveyLabelTranslations(
                            "発表で印象に残ったことは何ですか？", "What stood out from the presentation?"))),
                    new("suggestion", "発表への提案があればお書きください。", SurveyFieldType.Text, false, [],
                        new SurveyFieldConstraints(LabelTranslations: new SurveyLabelTranslations(
                            "発表への提案があればお書きください。", "What would you suggest for the presentation?"))),
                ];
                createdAction = "aq.form.template.instantiate";
            }
            if (request.CopyFrom is { } source)
            {
                if (source.FormId == Guid.Empty || source.VersionId == Guid.Empty)
                    return Invalid<AqFormCreated>("Supply an existing source form and version.");
                var sourceForm = await RequireFormAsync(source.FormId, token);
                if (!sourceForm.IsSuccess)
                    return Failure<AqFormCreated>(sourceForm.ErrorDetail!);
                var sourceVersion = await store.FindCommonVersionAsync(source.FormId, source.VersionId, token);
                if (sourceVersion is null)
                    return NotFound<AqFormCreated>();
                description ??= sourceForm.Value!.Description;
                draftFields = sourceVersion.Fields.OrderBy(field => field.SortOrder).Select(field => field.ToSurveyField()).ToArray();
                createdAction = "aq.form.duplicate";
            }

            var form = FormDefinition.Create(currentTenant.TenantId, actor, workspaceId, groupId, projectId,
                FormPurpose.Survey, request.Title, description);
            store.Add(form);
            if (templateVersion is not null && templateIntentId is { } templateIntent)
                store.Add(SurveyTemplateInstantiation.Record(form, templateVersion, templateIntent));
            if (request.CreationIntentId is { } creationIntent && requestDigest is not null)
                store.Add(SurveyCreationIntent.Record(form, creationIntent, requestDigest));
            if (draftFields is not null)
            {
                var draft = SurveyQuestionDraft.Create(form);
                var sections = SurveySections.FromFields(draftFields).ToDictionary(
                    section => section.SectionKey, section => section with { SectionKey = Guid.NewGuid().ToString("N") },
                    StringComparer.Ordinal);
                draft.ReplaceQuestions(draftFields.Select(field => field with
                    {
                        FieldKey = Guid.NewGuid().ToString("N"),
                        Constraints = field.Constraints?.Section is { } section
                            ? field.Constraints with { Section = sections[section.SectionKey] }
                            : field.Constraints,
                        Options = field.Options.Select(option => option with { OptionKey = Guid.NewGuid().ToString("N") }).ToArray()
                    }).ToArray());
                store.Add(draft);
                if (workspaceId is { } draftWorkspace)
                    await StageWorkspaceDraftInvalidationAsync(form.Id, draftWorkspace, token);
            }
            await AuditAsync(actor, createdAction, form.Id, token, templateVersion is null ? null
                : new Dictionary<string, object?>
                {
                    ["templateVersionId"] = templateVersion.Id, ["appliedDefault"] = !hasExplicitSource,
                    ["policyRevision"] = hasExplicitSource ? null : policy.Policy?.Revision
                });
            return Success(new AqFormCreated(form.Id, "draft", form.VersionNo));
        }, cancellationToken);

    public async Task<Result<AqManagementPage<AqVersionSummary>>> ListCommonVersionsAsync(
        Guid formId, string? cursor, int pageSize, CancellationToken cancellationToken)
    {
        var form = await RequireFormAsync(formId, cancellationToken, allowOwnAuthor: true);
        return form.IsSuccess
            ? await PageAsync<FormVersion, AqVersionSummary>(x => x.FormDefinitionId == formId, formId, cursor, pageSize,
                item => new(item.Id, "published", item.Number), cancellationToken)
            : Failure<AqManagementPage<AqVersionSummary>>(form.ErrorDetail!);
    }

    public async Task<Result<AqVersionDetail>> GetCommonVersionAsync(Guid formId, Guid versionId, CancellationToken cancellationToken)
    {
        var form = await RequireFormAsync(formId, cancellationToken, allowOwnAuthor: true);
        if (!form.IsSuccess)
            return Failure<AqVersionDetail>(form.ErrorDetail!);
        var item = await store.FindCommonVersionAsync(formId, versionId, cancellationToken);
        return item is null ? NotFound<AqVersionDetail>() : Success(ToVersionDetail(item.Id, item.Number, item.Fields,
            item.CompatibilityChangeReason, item.ReadWorkspaceLocalizedContent()));
    }

    public Task<Result<AqVersionSummary>> PublishCommonVersionAsync(
        Guid formId, AqPublishQuestionVersionRequest request, CancellationToken cancellationToken) =>
        store.WriteAsync(async token =>
        {
            var result = await RequireFormAsync(formId, token, allowOwnAuthor: true);
            if (!result.IsSuccess)
                return Failure<AqVersionSummary>(result.ErrorDetail!);
            var form = result.Value!;
            var workspaceId = await ResolveFormWorkspaceAsync(form.WorkspaceId, form.GroupId, form.ProjectId, token);
            if (workspaceId is null)
                return NotFound<AqVersionSummary>();
            var actor = currentUser.UserId!.Value;
            var managed = await HasAsync(actor, workspaceId.Value, Manage, token) &&
                await forms.CanCreateForm(actor, form.WorkspaceId, form.GroupId, form.ProjectId, token) &&
                await HasAsync(actor, workspaceId.Value, EditQuestions, token);
            if (form is { WorkspaceId: not null, GroupId: null, ProjectId: null } && form.CreatedByUserId != actor)
                return NotFound<AqVersionSummary>();
            if (!managed && !await HasOwnFormAuthoringAsync(actor, form, token))
                return NotFound<AqVersionSummary>();

            var versionError = CheckVersion<AqVersionSummary>(form.VersionNo, request.ExpectedVersionNo);
            if (versionError is not null)
                return versionError;
            var reviewed = await ResolvePublicationFieldsAsync(formId, false, request, token,
                supportsWorkspaceBranches: managed && form.WorkspaceId is not null && form.Purpose == FormPurpose.Survey);
            if (!reviewed.IsSuccess)
                return Failure<AqVersionSummary>(reviewed.ErrorDetail!);
            var (fields, draft) = reviewed.Value;
            if (request.AcceptIncompatiblePublication)
                return Invalid<AqVersionSummary>("Confirm the replacement separately on each affected target.");
            if (fields.Count == 0)
                return Invalid<AqVersionSummary>("Supply at least one common field and a publish action.");

            // Publishing a new common version leaves existing target bindings unchanged.
            // A deliberate change without lineage requires a saved, reviewed draft.
            var changeReason = draft is not null && !string.IsNullOrWhiteSpace(request.ChangeReason)
                ? request.ChangeReason.Trim()
                : null;
            FormVersion? previous = null;
            if (request.Compatibility is not null)
            {
                var previousId = await store.FindAsync<FormVersion>(
                    x => x.FormDefinitionId == formId && x.Number == form.VersionNo - 1, token);
                previous = previousId is null ? null : await store.FindCommonVersionAsync(formId, previousId.Id, token);
                if (!CompatibleChange(previous?.Fields, fields, request))
                    return Conflict<AqVersionSummary>("An explicit correction must preserve the preceding field set and answer contracts.");
            }
            else if (changeReason is null && await store.AnyAsync<FormSubmission>(
                         x => x.FormDefinitionId == formId && (x.SurveyTargetId != null || x.WorkspaceSurveyPublicationId != null), token))
            {
                return Conflict<AqVersionSummary>("Review the saved draft and supply a reason to publish without analytical compatibility.");
            }

            var appearance = await PinWorkspaceFormAppearanceAsync(form, draft, token);
            if (!appearance.IsSuccess)
                return Failure<AqVersionSummary>(appearance.ErrorDetail!);

            var nextNumber = checked((int)form.VersionNo);
            var now = clock.UtcNow;
            var branches = draft?.CompileSavedBranchRules();
            var version = previous is null
                ? FormVersion.Publish(form, nextNumber, fields, now, changeReason, appearance.Value, branches)
                : FormVersion.PublishCorrection(form, previous, nextNumber, fields, now, request.ChangeReason!,
                    appearance.Value, branches);
            form.AdvancePublicationVersion(request.ExpectedVersionNo);
            draft?.AdvancePublicationRevision();
            store.Add(version);
            var action = previous is null && changeReason is not null
                ? "aq.form.version.publish-unlinked"
                : "aq.form.version.publish";
            await AuditQuestionVersionAsync(currentUser.UserId!.Value, action, version.Id, formId,
                nextNumber, request.ExpectedDraftRevision, token);
            await InvalidateWorkspaceDraftAsync(formId, false, token);
            return Success(new AqVersionSummary(version.Id, "published", version.Number));
        }, cancellationToken);

    public async Task<Result<AqManagementPage<AqCampaignSummary>>> ListCampaignsAsync(
        Guid eventId, string? cursor, int pageSize, CancellationToken cancellationToken)
    {
        var scope = await RequireEventAsync(eventId, Manage, cancellationToken);
        if (!scope.IsSuccess)
            return Failure<AqManagementPage<AqCampaignSummary>>(scope.ErrorDetail!);
        var (actor, _, project) = scope.Value!;
        var visibility = await privacy.VisibleFormsAsync(actor, project.WorkspaceId, cancellationToken);
        return await PageAsync<SurveyCampaign, AqCampaignSummary>(
            (after, take, token) => store.PageVisibleCampaignsAsync(eventId, visibility, after, take, token),
            eventId, cursor, pageSize, ToCampaign, cancellationToken);
    }

    public async Task<Result<AqCampaignSummary>> GetCampaignAsync(Guid campaignId, CancellationToken cancellationToken)
    {
        var scoped = await RequireCampaignAsync(campaignId, Manage, cancellationToken);
        return scoped.IsSuccess
            ? Success(ToCampaign(scoped.Value.Campaign))
            : Failure<AqCampaignSummary>(scoped.ErrorDetail!);
    }

    public Task<Result<AqCampaignSummary>> CreateCampaignAsync(
        Guid eventId, AqCreateCampaignRequest request, CancellationToken cancellationToken) =>
        WriteEventAsync(eventId, Manage, async (scope, token) =>
        {
            var settings = await store.FindAsync<EventFeedbackSettings>(x => x.EventId == eventId, token);
            if (settings is null || request.PolicyRef is { } policyRef && policyRef != eventId)
                return Invalid<AqCampaignSummary>("Configure the selected Event survey policy first.");
            var definition = await store.FindAsync<FormDefinition>(x => x.Id == request.FormDefinitionId
                && x.Purpose == FormPurpose.Survey && x.DeletedAt == null && x.Status != FormStatus.Archived &&
                (x.ProjectId == scope.Project.Id || x.WorkspaceId == scope.Project.WorkspaceId ||
                    scope.Project.GroupId != null && x.GroupId == scope.Project.GroupId), token);
            if (definition is null ||
                !await privacy.AllowsFormAsync(scope.Actor, scope.Project.WorkspaceId, definition.Id, token))
                return NotFound<AqCampaignSummary>();
            var item = SurveyCampaign.Create(scope.Event, scope.Project, definition);
            store.Add(item);
            await AuditAsync(scope.Actor, "aq.campaign.create", item.Id, token);
            return Success(ToCampaign(item));
        }, cancellationToken);

    public Task<Result<AqCampaignSummary>> UpdateCampaignAsync(
        Guid campaignId, AqUpdateCampaignRequest request, CancellationToken cancellationToken) =>
        store.WriteAsync(async token =>
        {
            var scoped = await RequireCampaignAsync(campaignId, Manage, token);
            if (!scoped.IsSuccess)
                return Failure<AqCampaignSummary>(scoped.ErrorDetail!);
            var (scope, item) = scoped.Value;
            var versionError = CheckVersion<AqCampaignSummary>(item.VersionNo, request.ExpectedVersionNo);
            if (versionError is not null)
                return versionError;
            if (request.Retention is not null)
            {
                if (!await HasAsync(scope.Actor, scope.Project.WorkspaceId, ManageRetention, token))
                    return Failure<AqCampaignSummary>(new("CapabilityDenied", "Retention policy management is separately authorized."));
                return Conflict<AqCampaignSummary>("No approved retention policy is available in this scope.");
            }
            if ((request.Enabled == true || request.Published == true) && !await IsActiveDistributionFormAsync(item.FormDefinitionId, token))
                return NotFound<AqCampaignSummary>();

            if (request.Enabled is null && request.Published is null && request.ResponseCapacity is null)
                return Invalid<AqCampaignSummary>("Provide a campaign setting to update.");
            var capacityError = ValidateResponseCapacity<AqCampaignSummary>(request.ResponseCapacity, item.ResponseCapacityHistoryReconciled);
            if (capacityError is not null)
                return capacityError;
            item.SetPublication(request.ExpectedVersionNo, request.Enabled ?? item.IsEnabled, request.Published ?? item.IsPublished,
                request.ResponseCapacity is { } capacity ? new SurveyResponseLimitChange(capacity.Limit) : null);
            await AuditAsync(scope.Actor, "aq.campaign.settings.update", item.Id, token);
            return Success(ToCampaign(item));
        }, cancellationToken);

    public async Task<Result<AqManagementPage<AqTargetSummary>>> ListTargetsAsync(
        Guid campaignId, string? cursor, int pageSize, CancellationToken cancellationToken)
    {
        var scoped = await RequireCampaignAsync(campaignId, Manage, cancellationToken);
        if (!scoped.IsSuccess)
            return Failure<AqManagementPage<AqTargetSummary>>(scoped.ErrorDetail!);
        if (pageSize is < 1 or > 100 || !TryReadCursor<SurveyTarget>(cursor, campaignId, out var after))
            return Invalid<AqManagementPage<AqTargetSummary>>("The cursor or page size is invalid.");

        var settings = await store.FindAsync<EventFeedbackSettings>(x => x.EventId == scoped.Value.Campaign.EventId, cancellationToken);
        var rows = await store.PageAsync<SurveyTarget>(x => x.CampaignId == campaignId, after, pageSize + 1, cancellationToken);
        var publishedIds = rows.Take(pageSize).Select(x => x.PublishedSchemaId).OfType<Guid>().ToArray();
        var schemas = await store.PageAsync<PublishedSurveySchema>(x => Enumerable.Contains(publishedIds, x.Id), null, pageSize, cancellationToken);
        var bySchemaId = schemas.ToDictionary(x => x.Id);
        var items = rows.Take(pageSize).Select(item => ToTarget(item,
            item.PublishedSchemaId is { } id ? bySchemaId.GetValueOrDefault(id) : null, settings)).ToArray();
        return Success(new AqManagementPage<AqTargetSummary>(items,
            rows.Count > pageSize ? MakeCursor<SurveyTarget>(rows[pageSize - 1].Id, campaignId) : null));
    }

    public async Task<Result<AqTargetSummary>> GetTargetAsync(Guid targetId, CancellationToken cancellationToken)
    {
        var scoped = await RequireTargetAsync(targetId, Manage, cancellationToken);
        if (!scoped.IsSuccess)
            return Failure<AqTargetSummary>(scoped.ErrorDetail!);
        var item = scoped.Value.Target;
        var settings = await store.FindAsync<EventFeedbackSettings>(x => x.EventId == item.EventId, cancellationToken);
        var publication = await CurrentPublicationAsync(item, cancellationToken);
        return Success(ToTarget(item, publication, settings));
    }

    public async Task<Result<AqPinnedTargetAppearance>> ReadPinnedTargetAppearanceAsync(
        Guid targetId, long expectedVersionNo, CancellationToken cancellationToken)
    {
        var scoped = await RequireTargetAsync(targetId, Manage, cancellationToken);
        if (!scoped.IsSuccess)
            return Failure<AqPinnedTargetAppearance>(scoped.ErrorDetail!);

        var target = scoped.Value.Target;
        var versionError = CheckVersion<AqPinnedTargetAppearance>(target.VersionNo, expectedVersionNo);
        if (versionError is not null)
            return versionError;

        var publication = await CurrentPublicationAsync(target, cancellationToken);
        if (publication is null)
            return NotFound<AqPinnedTargetAppearance>();

        AqPinnedTargetTheme? theme = null;
        if (publication.AppearanceSnapshotJson is { } json)
        {
            try
            {
                var appearance = PublishedSurveyAppearance.ReadSnapshot(target, publication, json);
                if (appearance.RenderTheme)
                {
                    var pinned = appearance.Theme;
                    theme = new(pinned.Background.ToString(), pinned.Text.ToString(), pinned.ActionBackground.ToString(),
                        pinned.ActionText.ToString(), Wire(pinned.Font), Wire(pinned.Radius), Wire(pinned.Spacing));
                }
            }
            catch (Exception exception) when (exception is ArgumentException or JsonException or InvalidOperationException)
            {
                return Conflict<AqPinnedTargetAppearance>("The pinned appearance could not be read.");
            }
        }

        var approved = await FindActiveEventHeaderAsync(targetId, cancellationToken);
        return Success(new AqPinnedTargetAppearance(target.VersionNo, theme,
            approved?.PublishedSurveySchemaId == publication.Id ? approved.Id : null));
    }

    public Task<Result<AqTargetSummary>> CreateTargetAsync(
        Guid campaignId, AqCreateTargetRequest request, CancellationToken cancellationToken) =>
        store.WriteAsync(async token =>
        {
            var scoped = await RequireCampaignAsync(campaignId, Manage, token);
            if (!scoped.IsSuccess)
                return Failure<AqTargetSummary>(scoped.ErrorDetail!);
            var (scope, campaign) = scoped.Value;
            if (!await IsActiveDistributionFormAsync(campaign.FormDefinitionId, token))
                return NotFound<AqTargetSummary>();

            var presentation = await store.FindAsync<Presentation>(
                x => x.Id == request.PresentationId && x.EventId == campaign.EventId, token);
            var settings = await store.FindAsync<EventFeedbackSettings>(x => x.EventId == campaign.EventId, token);
            var common = await store.FindCommonVersionAsync(campaign.FormDefinitionId, request.CommonVersionId, token);
            if (presentation is null || common is null)
                return NotFound<AqTargetSummary>();
            if (settings is null || request.Settings is not { } boundaries)
                return Invalid<AqTargetSummary>("Configure the Event reception and supply target settings.");
            var duplicate = await store.FindAsync<SurveyTarget>(
                x => x.CampaignId == campaignId && x.PresentationId == presentation.Id, token);
            if (duplicate is not null)
                return Conflict<AqTargetSummary>("The campaign already has a target for this presentation.");

            var hasPreset = TryWireEnum(request.PublicThemePreset, out FormDesignPreset preset);
            if (request.PublicThemePreset is not null && !hasPreset)
                return Failure<AqTargetSummary>(new("ValidationFailed",
                    "Select a supported survey theme.", Target: "publicThemePreset"));
            var design = hasPreset ? FormDesignSnapshot.Preset(preset) : null;
            var description = request.PublicDescriptionMarkdown;

            var target = SurveyTarget.Create(campaign, presentation, NewOpaqueToken());
            target.Configure(target.VersionNo, settings, boundaries.StartAt, boundaries.EndAt, boundaries.Enabled, boundaries.ResultsStopped,
                receptionStopped: boundaries.ReceptionStopped, requiresConfirmation: boundaries.RequiresConfirmation);
            var now = clock.UtcNow;
            var emptyVersion = TargetQuestionSetVersion.Publish(target, 1, [], now);
            PublishedSurveySchema composition;
            var versionRef = NewOpaqueToken();
            try
            {
                composition = design is not null || description is { Length: > 0 }
                    ? PublishedSurveyAppearance.Compose(target, common, emptyVersion, versionRef, now,
                        null, null, null, design, description, renderTheme: design is not null).Schema
                    : PublishedSurveySchema.Compose(target, common, emptyVersion, versionRef, now);
            }
            catch (ArgumentException) when (request.PublicDescriptionMarkdown is { Length: > 0 })
            {
                return Failure<AqTargetSummary>(new("ValidationFailed",
                    "Shorten the public survey description or remove invalid characters.", Target: "publicDescriptionMarkdown"));
            }

            store.Add(target);
            await store.FlushAsync(token);
            store.Add(emptyVersion);
            store.Add(composition);
            await store.FlushAsync(token);
            target.Publish(target.VersionNo, composition);
            var entryRef = IssueTargetCode(target);
            await AuditAsync(scope.Actor, "aq.target.create", target.Id, token);
            return Success(ToTarget(target, composition, settings) with { SurveyEntryRef = entryRef });
        }, cancellationToken);

    public Task<Result<AqTargetSummary>> UpdateTargetAsync(Guid targetId, AqUpdateTargetRequest request, CancellationToken cancellationToken) =>
        store.WriteAsync(async token =>
        {
            var scoped = await RequireTargetAsync(targetId, Manage, token);
            if (!scoped.IsSuccess)
                return Failure<AqTargetSummary>(scoped.ErrorDetail!);
            var (scope, target) = scoped.Value;
            var versionError = CheckVersion<AqTargetSummary>(target.VersionNo, request.ExpectedVersionNo);
            if (versionError is not null)
                return versionError;
            var settings = await store.FindAsync<EventFeedbackSettings>(x => x.EventId == target.EventId, token);
            if (settings is null)
                return Conflict<AqTargetSummary>("Configure the Event reception first.");
            if ((request.Enabled == true || request.ReceptionStopped == false) &&
                !await IsActiveDistributionFormAsync(target.FormDefinitionId, token))
                return NotFound<AqTargetSummary>();

            if (request.CommonVersionId is { } versionId)
            {
                return await RepinCommonVersionAsync(scope, target, settings, versionId, request, token);
            }
            if (request.AcceptIncompatiblePublication)
                return Invalid<AqTargetSummary>("Select the replacement common publication to confirm the change.");
            if (!TryDateBoundary(request.StartAt, target.StartsAtUtc, out var start)
                || !TryDateBoundary(request.EndAt, target.EndsAtUtc, out var end))
                return Invalid<AqTargetSummary>("Target reception boundaries must be valid timestamps or null.");
            var capacityError = ValidateResponseCapacity<AqTargetSummary>(request.ResponseCapacity, target.ResponseCapacityHistoryReconciled);
            if (capacityError is not null)
                return capacityError;

            var publication = await CurrentPublicationAsync(target, token);
            var desiredResultsStop = request.ResultsStopped ?? target.ResultsStopped;
            var affected = desiredResultsStop != target.ResultsStopped ? new[] { target.PresentationId } : [];
            var readers = await CaptureFeedbackAccessAsync(affected, token);
            var recordStop = receptionStopNotices.Enabled && !target.ReceptionStopped && request.ReceptionStopped == true;
            target.Configure(request.ExpectedVersionNo, settings, start, end,
                request.Enabled ?? target.IsEnabled, desiredResultsStop,
                request.ResponseCapacity is { } capacity ? new SurveyResponseLimitChange(capacity.Limit) : null,
                request.ReceptionStopped, request.RequiresConfirmation);
            if (recordStop)
                await RecordReceptionStopNoticeAsync(target, token);
            await AuditAsync(scope.Actor, "aq.target.settings.update", target.Id, token);
            await PublishFeedbackAccessChangesAsync(affected, readers, token);
            return Success(ToTarget(target, publication, settings));
        }, cancellationToken);

    public async Task<Result<AqManagementPage<AqVersionSummary>>> ListTargetVersionsAsync(
        Guid targetId, string? cursor, int pageSize, CancellationToken cancellationToken)
    {
        var scoped = await RequireTargetAsync(targetId, EditQuestions, cancellationToken);
        if (!scoped.IsSuccess)
            return Failure<AqManagementPage<AqVersionSummary>>(scoped.ErrorDetail!);
        var current = await CurrentPublicationAsync(scoped.Value.Target, cancellationToken);
        return await PageAsync<TargetQuestionSetVersion, AqVersionSummary>(
            (after, take, token) => store.PagePublishedAdditionalVersionsAsync(targetId, after, take, token,
                includePrepared: current?.PublicBranchGraphVersionId is not null),
            targetId, cursor, pageSize, item => new(item.Id, "published", item.Number), cancellationToken);
    }

    public async Task<Result<AqVersionDetail>> GetTargetVersionAsync(Guid targetId, Guid versionId, CancellationToken cancellationToken)
    {
        var scoped = await RequireTargetAsync(targetId, EditQuestions, cancellationToken);
        if (!scoped.IsSuccess)
            return Failure<AqVersionDetail>(scoped.ErrorDetail!);

        var current = await CurrentPublicationAsync(scoped.Value.Target, cancellationToken);
        var item = await store.FindPublishedAdditionalVersionAsync(targetId, versionId, cancellationToken,
            includePrepared: current?.PublicBranchGraphVersionId is not null);
        return item is null ? NotFound<AqVersionDetail>() : Success(ToVersionDetail(item.Id, item.Number, item.Fields, item.CompatibilityChangeReason));
    }

    public Task<Result<AqVersionSummary>> PublishTargetVersionAsync(
        Guid targetId, AqPublishQuestionVersionRequest request, CancellationToken cancellationToken) =>
        store.WriteAsync(async token =>
        {
            var scoped = await RequireTargetAsync(targetId, EditQuestions, token);
            if (!scoped.IsSuccess)
                return Failure<AqVersionSummary>(scoped.ErrorDetail!);
            var (scope, target) = scoped.Value;
            if (!await HasAsync(scope.Actor, scope.Project.WorkspaceId, Manage, token))
                return NotFound<AqVersionSummary>();
            var versionError = CheckVersion<AqVersionSummary>(target.VersionNo, request.ExpectedVersionNo);
            if (versionError is not null)
                return versionError;
            var reviewed = await ResolvePublicationFieldsAsync(targetId, true, request, token);
            if (!reviewed.IsSuccess)
                return Failure<AqVersionSummary>(reviewed.ErrorDetail!);
            var (fields, draft) = reviewed.Value;

            var publication = await CurrentPublicationAsync(target, token);
            var common = publication is null ? null :
                await store.FindCommonVersionAsync(target.FormDefinitionId, publication.FormVersionId, token);
            if (common is null || publication is null)
                return Conflict<AqVersionSummary>("The target has no current published common version.");
            string? changeReason = null;
            if (request.AcceptIncompatiblePublication)
            {
                if (draft is null || request.Compatibility is not null || string.IsNullOrWhiteSpace(request.ChangeReason))
                    return Invalid<AqVersionSummary>("Review the saved draft and supply a reason to confirm a replacement without analytical compatibility.");
                changeReason = request.ChangeReason.Trim();
            }

            TargetQuestionSetVersion? previous = null;
            if (request.Compatibility is not null || changeReason is null &&
                await store.AnyAsync<FormSubmission>(x => x.SurveyTargetId == targetId, token))
            {
                previous = await store.FindPublishedAdditionalVersionAsync(targetId, publication.TargetQuestionSetVersionId, token);
                if (!CompatibleChange(previous?.Fields, fields, request))
                    return Conflict<AqVersionSummary>("An explicit correction must preserve the preceding field set and answer contracts.");
            }

            if (draft?.ReadCustomTheme() is not null)
                return Conflict<AqVersionSummary>("Remove the custom review proposal before publishing this target.");

            var now = clock.UtcNow;
            // Dormant branch compositions share the immutable component numbers without advancing the target.
            var latest = await store.ReadLatestAdditionalVersionNumberAsync(targetId, token);
            var next = Math.Max(target.VersionNo, (long)(latest ?? 0) + 1);
            if (next > int.MaxValue)
                return Conflict<AqVersionSummary>("The target question-set version limit is exhausted.");
            var nextNumber = (int)next;
            var addition = previous is null
                ? TargetQuestionSetVersion.Publish(target, nextNumber, fields, now, changeReason)
                : TargetQuestionSetVersion.PublishCorrection(target, previous, nextNumber, fields, now, request.ChangeReason!);
            if (publication.PublicBranchGraphVersionId is not null)
            {
                store.Add(addition);
                draft?.AdvancePublicationRevision();
                await AuditQuestionVersionAsync(scope.Actor, "aq.target.questions.prepare-branch", addition.Id, targetId,
                    nextNumber, request.ExpectedDraftRevision, token);
                return Success(new AqVersionSummary(addition.Id, "prepared", addition.Number));
            }

            if (publication.BranchSnapshotJson is not null)
                return Conflict<AqVersionSummary>("The current target publication could not be verified.");

            var composition = PublishedSurveySchema.Compose(target, common, addition, NewOpaqueToken(), now);
            var preset = draft?.ReadPublicThemePreset();
            if (!TryCarryPublishedDesign(target, publication, composition, preset))
                return Conflict<AqVersionSummary>("The current published design could not be preserved.");
            store.Add(addition);
            store.Add(composition);
            await store.FlushAsync(token);
            target.Publish(request.ExpectedVersionNo, composition);
            draft?.AdvancePublicationRevision();
            var action = changeReason is not null ? "aq.target.questions.publish-unlinked" : "aq.target.questions.publish";
            await AuditQuestionVersionAsync(scope.Actor, action, addition.Id, targetId,
                nextNumber, request.ExpectedDraftRevision, token, preset);
            return Success(new AqVersionSummary(addition.Id, "published", addition.Number));
        }, cancellationToken);

    private Task<bool> IsActiveDistributionFormAsync(Guid formId, CancellationToken token) =>
        store.AnyAsync<FormDefinition>(row => row.Id == formId && row.Purpose == FormPurpose.Survey &&
            row.DeletedAt == null && row.Status != FormStatus.Archived, token);

    private async Task<Result<FormDefinition>> RequireFormAsync(Guid formId, CancellationToken token,
        bool includeArchived = false, bool allowOwnAuthor = false)
    {
        if (!currentUser.IsAuthenticated || currentUser.UserId is not { } actor)
            return Failure<FormDefinition>(new("AuthenticationRequired", "Sign in to continue."));
        var form = await store.FindAsync<FormDefinition>(
            x => x.Id == formId && x.Purpose == FormPurpose.Survey && x.DeletedAt == null &&
                (includeArchived || x.Status != FormStatus.Archived), token);
        if (form is null || form.TenantId != currentTenant.TenantId ||
            (form is { WorkspaceId: { } directWorkspace, GroupId: null, ProjectId: null } &&
                !await AllowsWorkspaceSurveyManagedAccessAsync(actor, directWorkspace, formId, token)))
            return NotFound<FormDefinition>();
        var parent = await ResolveFormWorkspaceAsync(form.WorkspaceId, form.GroupId, form.ProjectId, token);
        if (parent is not null && await forms.CanCreateForm(actor, form.WorkspaceId, form.GroupId, form.ProjectId, token)
            && await HasAsync(actor, parent.Value, EditQuestions, token))
            return Success(form);

        return allowOwnAuthor && !includeArchived && await HasOwnFormAuthoringAsync(actor, form, token)
            ? Success(form) : NotFound<FormDefinition>();
    }

    private async Task<Guid?> ResolveFormWorkspaceAsync(Guid? workspaceId, Guid? groupId, Guid? projectId, CancellationToken token)
    {
        if (groupId is { } group)
            return (await store.FindAsync<Group>(x => x.Id == group && x.DeletedAt == null, token))?.WorkspaceId;
        if (projectId is { } project)
            return (await store.FindAsync<Project>(x => x.Id == project && x.DeletedAt == null, token))?.WorkspaceId;
        return workspaceId;
    }

    private async Task<Result<(EventScope Event, SurveyCampaign Campaign)>> RequireCampaignAsync(
        Guid campaignId, string capability, CancellationToken token, bool includeArchived = false)
    {
        if (!currentUser.IsAuthenticated)
            return Failure<(EventScope, SurveyCampaign)>(new("AuthenticationRequired", "Sign in to continue."));
        var item = await store.FindAsync<SurveyCampaign>(x => x.Id == campaignId, token);
        if (item is null)
            return NotFound<(EventScope, SurveyCampaign)>();
        var scope = await RequireEventAsync(item.EventId, capability, token, includeArchived);
        if (!scope.IsSuccess)
            return Failure<(EventScope, SurveyCampaign)>(scope.ErrorDetail!);
        var current = scope.Value!;
        return await privacy.AllowsFormAsync(current.Actor, current.Project.WorkspaceId, item.FormDefinitionId, token)
            ? Success((current, item)) : NotFound<(EventScope, SurveyCampaign)>();
    }

    public async Task<Result<FileImageCandidate>> ReadTargetDesignImageCandidateAsync(
        Guid targetId, Guid fileObjectId, Guid versionId, CancellationToken cancellationToken)
    {
        var target = await RequireTargetAsync(targetId, Manage, cancellationToken);
        if (!target.IsSuccess)
            return Failure<FileImageCandidate>(target.ErrorDetail!);
        var candidate = await fileActivity.ReadWorkspaceImageCandidateAsync(target.Value.Event.Project.WorkspaceId,
            fileObjectId, versionId, cancellationToken);
        if (!candidate.IsSuccess || !(await RequireTargetAsync(targetId, Manage, cancellationToken)).IsSuccess)
            return NotFound<FileImageCandidate>();
        return candidate;
    }

    public async Task<Result<FileImageCandidate>> ReadWorkspaceSurveyDesignImageCandidateAsync(
        Guid formId, Guid fileObjectId, Guid versionId, CancellationToken cancellationToken)
    {
        var authorized = await RequireFormAsync(formId, cancellationToken, allowOwnAuthor: true);
        if (!authorized.IsSuccess)
            return Failure<FileImageCandidate>(authorized.ErrorDetail!);
        if (authorized.Value is not { WorkspaceId: { } workspaceId, Status: not FormStatus.Archived })
            return NotFound<FileImageCandidate>();

        var candidate = await fileActivity.ReadWorkspaceImageCandidateAsync(workspaceId, fileObjectId, versionId,
            cancellationToken);
        if (!candidate.IsSuccess)
            return NotFound<FileImageCandidate>();

        var current = await RequireFormAsync(formId, cancellationToken, allowOwnAuthor: true);
        return current is { IsSuccess: true, Value: { Status: not FormStatus.Archived } form } &&
            form.WorkspaceId == workspaceId
            ? candidate : NotFound<FileImageCandidate>();
    }

    private async Task<Result<(EventScope Event, SurveyTarget Target)>> RequireTargetAsync(Guid id, string capability, CancellationToken token)
    {
        if (!currentUser.IsAuthenticated)
            return Failure<(EventScope, SurveyTarget)>(new("AuthenticationRequired", "Sign in to continue."));
        var item = await store.FindAsync<SurveyTarget>(x => x.Id == id, token);
        if (item is null)
            return NotFound<(EventScope, SurveyTarget)>();
        var scope = await RequireEventAsync(item.EventId, capability, token);
        if (!scope.IsSuccess)
            return Failure<(EventScope, SurveyTarget)>(scope.ErrorDetail!);
        var current = scope.Value!;
        return await privacy.AllowsFormAsync(current.Actor, current.Project.WorkspaceId, item.FormDefinitionId, token)
            ? Success((current, item)) : NotFound<(EventScope, SurveyTarget)>();
    }

    private Task<PublishedSurveySchema?> CurrentPublicationAsync(SurveyTarget item, CancellationToken token) =>
        item.PublishedSchemaId is { } id
            ? store.FindAsync<PublishedSurveySchema>(x => x.Id == id && x.SurveyTargetId == item.Id, token)
            : Task.FromResult<PublishedSurveySchema?>(null);

    private static bool TryFields(AqPublishQuestionVersionRequest request, out IReadOnlyList<SurveyField> fields)
    {
        var result = new List<SurveyField>();
        fields = result;
        if (request.Action != "publish" || request.Fields is not { } inputs)
            return false;
        foreach (var item in inputs)
        {
            if (!TryWireEnum(item.Type, out SurveyFieldType type) || item.Constraints?.SupportsChoiceOrder(type) == false)
                return false;
            var field = new SurveyField(item.FieldKey, item.Label, type, item.Required, item.Options ?? [], item.Constraints);
            if (!field.HasValidLabelTranslations())
                return false;
            result.Add(field);
        }
        return true;
    }

    private static bool CompatibleChange(
        IReadOnlyList<FormFieldDefinition>? previous, IReadOnlyList<SurveyField> next, AqPublishQuestionVersionRequest request)
    {
        if (previous is null || previous.Count != next.Count || request.Compatibility is not { } mapping
            || mapping.Count != next.Count || string.IsNullOrWhiteSpace(request.ChangeReason))
            return false;
        var oldOrdered = previous.OrderBy(x => x.SortOrder).ToArray();
        var expectedKeys = oldOrdered.Select(item => item.FieldKey).ToHashSet(StringComparer.Ordinal);
        foreach (var pair in mapping)
        {
            if (pair.PreviousFieldKey != pair.FieldKey || !expectedKeys.Remove(pair.FieldKey))
                return false;
        }
        for (var index = 0; index < next.Count; index++)
        {
            if (!oldOrdered[index].IsCompatibleCorrectionOf(next[index]))
                return false;
        }
        return true;
    }

    private static bool TryDateBoundary(JsonElement input, DateTimeOffset? previous, out DateTimeOffset? result)
    {
        result = previous;
        if (input.ValueKind == JsonValueKind.Undefined)
            return true;
        if (input.ValueKind == JsonValueKind.Null)
        {
            result = null;
            return true;
        }
        if (input.ValueKind != JsonValueKind.String || !input.TryGetDateTimeOffset(out var parsed))
            return false;
        result = parsed;
        return true;
    }

    private static AqFormSummary ToWorkspaceFormSummary(FormDefinition form, Guid actor, bool canManage) =>
        form.Status == FormStatus.Archived
            ? new(form.Id, form.Title, "survey", "archived", form.VersionNo, Description: form.Description,
                CanReadHistory: canManage, CreatedByCurrentActor: form.CreatedByUserId == actor,
                CreatedAtUtc: form.CreatedAt.ToUniversalTime(),
                LifecycleRevision: canManage ? FormLifecycleRevision(form) : null)
            : ToFormSummary(form) with
            {
                CanPublishFirstVersion = canManage && form.CreatedByUserId == actor && form.VersionNo == 1,
                CanManageOwnPublication = canManage && form.CreatedByUserId == actor && form.VersionNo > 1,
                ConfirmationMessage = form.WorkspaceConfirmationMessage,
                ContentSettings = form.ReadWorkspaceContentSettings(),
                CanReadHistory = canManage,
                CanEditPublishedMetadata = canManage && form.VersionNo > 1,
                CreatedByCurrentActor = form.CreatedByUserId == actor,
                CreatedAtUtc = form.CreatedAt.ToUniversalTime(),
                LifecycleRevision = canManage ? FormLifecycleRevision(form) : null
            };

    private static AqFormSummary ToFormSummary(FormDefinition item) =>
        new(item.Id, item.Title, "survey", item.Status == FormStatus.Archived ? "archived" :
            item.VersionNo > 1 ? "published" : "draft", item.VersionNo, Description: item.Description);

    private static AqVersionDetail ToVersionDetail(
        Guid id, long versionNo, IReadOnlyList<FormFieldDefinition> fields, string? changeReason,
        WorkspaceSurveyLocalizedContent? contentLocalization = null)
    {
        var ordered = fields.OrderBy(x => x.SortOrder).ToArray();
        var projection = ordered.Select(x => x.ToSurveyField()).Select(x => new AqFormField(
            x.FieldKey, x.Label, Wire(x.Type), x.Required, x.Options.Count == 0 ? null : x.Options, x.Constraints)).ToArray();
        return new AqVersionDetail(id, "published", versionNo, projection, changeReason, changeReason is null ? null :
            ordered.Where(x => x.CompatiblePreviousFieldId is not null)
                .Select(x => new AqFieldCompatibility(x.FieldKey, x.FieldKey)).ToArray(), contentLocalization);
    }

    private static Result<T>? ValidateResponseCapacity<T>(AqResponseCapacityChange? change, bool historyReconciled)
    {
        if (change?.Limit is not { } limit)
            return null;
        if (limit is < 0 or > SurveyResponseLimitChange.MaximumLimit)
            return Invalid<T>("The response limit must be a nonnegative integer supported by the client.");
        return historyReconciled ? null : Conflict<T>("The acceptance history must be reconciled before setting a response limit.");
    }

    private static AqCampaignSummary ToCampaign(SurveyCampaign item) =>
        new(item.Id, item.EventId, item.FormDefinitionId, item.VersionNo, item.IsEnabled, item.IsPublished, item.RetentionPolicyId,
            ToResponseCapacity(item.ResponseLimit, item.ResponseCapacityHistoryReconciled, item.AcceptedResponseCount));

    private static AqTargetSummary ToTarget(SurveyTarget item, PublishedSurveySchema? schema, EventFeedbackSettings? settings)
    {
        SurveyReceptionWindow? window = null;
        if (settings is not null)
        {
            var start = item.StartsAtUtc is { } targetStart && targetStart > settings.StartsAtUtc ? targetStart : settings.StartsAtUtc;
            var end = item.EndsAtUtc is { } targetEnd && targetEnd < settings.EndsAtUtc ? targetEnd : settings.EndsAtUtc;
            if (start < end)
                window = SurveyReceptionWindow.Intersect(settings, item);
        }
        return new(item.Id, item.CampaignId, item.PresentationId, schema?.FormVersionId ?? Guid.Empty, item.VersionNo,
            new(item.IsEnabled, item.ResultsStopped, item.StartsAtUtc, item.EndsAtUtc,
                item.ReceptionStopped, item.RequiresConfirmation), window?.StartsAtUtc, window?.EndsAtUtc,
            ResponseCapacity: ToResponseCapacity(item.ResponseLimit, item.ResponseCapacityHistoryReconciled,
                item.AcceptedResponseCount));
    }

    // The decimal string preserves the full bigint value through JavaScript clients.
    private static AqResponseCapacitySettings ToResponseCapacity(long? limit, bool reconciled, long acceptedCount) =>
        new(limit, reconciled, reconciled ? acceptedCount.ToString(CultureInfo.InvariantCulture) : null);

    private static string NewOpaqueToken() => Convert.ToHexStringLower(System.Security.Cryptography.RandomNumberGenerator.GetBytes(32));
}
