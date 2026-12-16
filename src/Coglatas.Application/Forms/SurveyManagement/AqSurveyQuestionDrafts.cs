using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;
using Coglatas.Application.Common;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;

namespace Coglatas.Application.Forms.SurveyManagement;

public sealed record AqDraftQuestion(AqFormField Field, long VersionNo);
public sealed record AqQuestionDraft(long Revision, IReadOnlyList<AqDraftQuestion> Questions, bool ArchiveEnabled,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<SurveySection>? Sections = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? PublicThemePreset = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] AqDraftBranchChange? Branch = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] AqCustomDraftTheme? CustomTheme = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] AqCustomDraftTheme? InheritedTheme = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] AqDraftHeader? Header = null);
public sealed record AqDraftArchivalPolicy(bool Enabled);
public sealed record AqReplaceQuestionDraftRequest(
    long? ExpectedVersionNo, IReadOnlyList<AqFormField>? Fields, Guid? RestoreFromVersionId = null, bool Archive = false,
    IReadOnlyList<SurveySection>? Sections = null, AqDraftAppearanceChange? Appearance = null, AqDraftBranchChange? Branch = null,
    AqDraftHeaderChange? Header = null);
public sealed record AqDraftHeaderChange([property: JsonRequired] AqDraftHeaderSelection? Selection,
    string? ExpectedContentSha256 = null);
public sealed record AqDraftHeaderCrop(decimal Left, decimal Top, decimal Width, decimal Height);
public sealed record AqDraftHeaderSelection(Guid FileObjectId, Guid VersionId, bool IsDecorative, string? AlternativeText,
    AqDraftHeaderCrop? Crop, string Placement);
public sealed record AqDraftHeader(AqDraftHeaderSelection Selection, string ContentSha256);
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record AqDraftAppearanceChange([property: JsonRequired] string? PublicThemePreset, AqCustomDraftTheme? CustomTheme = null);
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record AqCustomDraftTheme(string Background, string Text, string ActionBackground, string ActionText,
    string Mode, string Font, string Radius, string Spacing);
public sealed record AqDraftBranchChange([property: JsonRequired] JsonElement? Rules);
public sealed record AqUpdateDraftQuestionRequest(long? ExpectedVersionNo, AqFormField? Field);

public sealed partial class AqSurveyManagementService
{
    public async Task<Result<AqQuestionDraft>> GetQuestionDraftAsync(
        Guid ownerId, bool forTarget, CancellationToken cancellationToken)
    {
        var owner = await RequireDraftOwnerAsync(ownerId, forTarget, cancellationToken, allowOwnAuthor: true);
        if (!owner.IsSuccess)
            return Failure<AqQuestionDraft>(owner.ErrorDetail!);
        var draft = ToDraft(await FindDraftAsync(ownerId, forTarget, cancellationToken));
        if (!forTarget)
        {
            var form = await store.FindAsync<FormDefinition>(item => item.Id == ownerId, cancellationToken);
            if (form?.WorkspaceId is { } workspaceId)
            {
                var inherited = await ReadWorkspaceFormAppearanceLayerAsync(workspaceId, cancellationToken);
                if (inherited is null)
                    return Conflict<AqQuestionDraft>("The inherited Workspace appearance could not be read.");
                draft = draft with { InheritedTheme = ToDraftTheme(FormDesignSnapshot.Preview(null, inherited, null, null).Theme) };
            }
        }

        owner = await RequireDraftOwnerAsync(ownerId, forTarget, cancellationToken, allowOwnAuthor: true);
        return owner.IsSuccess ? Success(draft) : Failure<AqQuestionDraft>(owner.ErrorDetail!);
    }

    public Task<Result<AqQuestionDraft>> ReplaceQuestionDraftAsync(
        Guid ownerId, bool forTarget, AqReplaceQuestionDraftRequest request, CancellationToken cancellationToken)
    {
        if (request.Archive)
            return ArchiveQuestionDraftAsync(ownerId, forTarget, request, cancellationToken);
        if (request.RestoreFromVersionId is { } versionId)
            return RestoreQuestionDraftAsync(ownerId, forTarget, versionId, request, cancellationToken);

        return SaveQuestionDraftAsync(ownerId, forTarget, request, cancellationToken);
    }

    private Task<Result<AqQuestionDraft>> SaveQuestionDraftAsync(
        Guid ownerId, bool forTarget, AqReplaceQuestionDraftRequest request, CancellationToken cancellationToken) =>
        store.WriteAsync(async token =>
        {
            // Keep advanced header, branch, and appearance commands on the
            // existing authority path until their separate own-author review.
            var basicOwnDraft = request.Header is null && request.Branch is null && request.Appearance is null;
            var owner = await RequireDraftOwnerAsync(ownerId, forTarget, token, allowOwnAuthor: basicOwnDraft);
            if (!owner.IsSuccess)
                return Failure<AqQuestionDraft>(owner.ErrorDetail!);
            if (request.ExpectedVersionNo is not >= 0 || request.Fields is not { } inputs)
                return Invalid<AqQuestionDraft>("Supply the expected draft revision and the ordered questions.");
            if (forTarget && request.Branch is not null)
                return Invalid<AqQuestionDraft>("Save branching rules on the common survey draft.");
            if (request.Branch is not null && (request.Appearance is not null || request.Header is not null))
                return Invalid<AqQuestionDraft>("Save appearance and branching in separate draft changes.");
            var existing = await FindDraftAsync(ownerId, forTarget, token);
            if ((existing?.Revision ?? 0) != request.ExpectedVersionNo)
                return DraftConflict();

            FormDesignPreset? selectedPreset = null;
            FormDesignTheme? customTheme = null;
            if (request.Appearance is { } appearance)
            {
                if (forTarget)
                {
                    var target = await RequireTargetAsync(ownerId, Manage, token);
                    if (!target.IsSuccess)
                        return Failure<AqQuestionDraft>(target.ErrorDetail!);
                }
                else if (!await store.AnyAsync<FormDefinition>(item => item.Id == ownerId && item.WorkspaceId != null, token))
                {
                    return Invalid<AqQuestionDraft>("Select a public theme on a Workspace or presentation survey draft.");
                }
                if (appearance.CustomTheme is { } custom)
                {
                    if (appearance.PublicThemePreset != "custom" || !TryReadCustomTheme(custom, out customTheme))
                        return Failure<AqQuestionDraft>(new("ValidationFailed",
                            "Supply supported theme tokens with sufficient contrast.", Target: "customTheme"));
                }
                else if (appearance.PublicThemePreset is { } preset)
                {
                    if (!TryWireEnum(preset, out FormDesignPreset parsed))
                        return Failure<AqQuestionDraft>(new("ValidationFailed",
                            "Select a supported survey theme.", Target: "publicThemePreset"));
                    selectedPreset = parsed;
                }
            }

            var fields = new List<SurveyField>(inputs.Count);
            foreach (var input in inputs)
            {
                if (!TryDraftField(input, out var field))
                    return Invalid<AqQuestionDraft>("Each draft question needs a supported type.");
                fields.Add(field);
            }

            SurveyQuestionDraft.SurveyDraftHeader? header = null;
            if (request.Header is { } headerChange)
            {
                if (!forTarget && !await store.AnyAsync<FormDefinition>(item => item.Id == ownerId &&
                    item.WorkspaceId != null && item.Status != FormStatus.Archived, token))
                    return Invalid<AqQuestionDraft>("Select a header on a Workspace survey draft.");
                if (headerChange.Selection is { } selection)
                {
                    if (!TryWireEnum(selection.Placement, out FormDesignImagePlacement placement))
                        return Invalid<AqQuestionDraft>("Select a supported header placement.");
                    if (selection.IsDecorative ? !string.IsNullOrWhiteSpace(selection.AlternativeText)
                        : selection.AlternativeText?.Trim().Length is not (> 0 and <= 500))
                        return Invalid<AqQuestionDraft>("Supply alternative text only for meaningful header images.");
                    FormDesignCrop? crop;
                    try
                    {
                        crop = selection.Crop is { } bounds
                            ? new FormDesignCrop(bounds.Left, bounds.Top, bounds.Width, bounds.Height) : null;
                    }
                    catch (ArgumentException)
                    {
                        return Invalid<AqQuestionDraft>("The header crop must stay within the image.");
                    }
                    var candidate = forTarget
                        ? await ReadTargetDesignImageCandidateAsync(ownerId, selection.FileObjectId, selection.VersionId, token)
                        : await ReadWorkspaceSurveyDesignImageCandidateAsync(ownerId, selection.FileObjectId, selection.VersionId, token);
                    if (!candidate.IsSuccess)
                        return Invalid<AqQuestionDraft>("Choose an available Workspace image version.");
                    var digest = Convert.ToHexString(SHA256.HashData(candidate.Value!.Content));
                    if (!string.Equals(digest, headerChange.ExpectedContentSha256, StringComparison.OrdinalIgnoreCase))
                        return Invalid<AqQuestionDraft>("The Workspace image changed. Choose its current version.");
                    var asset = new FormDesignAsset(selection.FileObjectId, digest, selection.IsDecorative,
                        selection.AlternativeText, crop, placement);
                    header = new SurveyQuestionDraft.SurveyDraftHeader(selection.VersionId, asset);
                }
            }

            var draft = existing ?? owner.Value!;
            var previousRevision = draft.Revision;
            var sections = request.Sections;
            if (sections is null && draft.ReadSections() is { Count: > 0 } previousSections)
            {
                // Older editors omit the section list. Retain existing assignments and reject inconsistent order.
                sections = previousSections;
                var assignments = draft.ReadQuestions().ToDictionary(question => question.Field.FieldKey,
                    question => question.Field.Constraints?.Section, StringComparer.Ordinal);
                for (var index = 0; index < fields.Count; index++)
                {
                    var field = fields[index];
                    if (field.Constraints?.Section is null && assignments.GetValueOrDefault(field.FieldKey) is { } section)
                        fields[index] = field with { Constraints = (field.Constraints ?? new SurveyFieldConstraints()) with { Section = section } };
                }
            }
            if (request.Branch is { } branch)
                draft.ReplaceQuestionsAndBranchRules(fields, sections, branch.Rules is { } rules
                    ? AqDraftBranchDecimals.ToDomain(rules) : null);
            else if (request.Header is not null)
                draft.ReplaceQuestionsAndHeader(fields, sections, header, request.Appearance is not null, selectedPreset, customTheme);
            else if (customTheme is not null)
                draft.ReplaceQuestionsAndCustomTheme(fields, sections, customTheme);
            else if (request.Appearance is not null)
                draft.ReplaceQuestions(fields, sections, selectedPreset);
            else
                draft.ReplaceQuestions(fields, sections);
            if (existing is null)
                await AddNewQuestionDraftAsync(ownerId, forTarget, draft, token);
            if (draft.Revision != previousRevision)
            {
                await AuditDraftRevisionAsync(ownerId, forTarget, draft.Revision, token, request.Appearance);
                await InvalidateWorkspaceDraftAsync(ownerId, forTarget, token);
            }

            return Success(ToDraft(draft));
        }, cancellationToken);

    private Task<Result<AqQuestionDraft>> RestoreQuestionDraftAsync(
        Guid ownerId, bool forTarget, Guid versionId, AqReplaceQuestionDraftRequest request,
        CancellationToken cancellationToken) =>
        store.WriteAsync(async token =>
        {
            if (request.ExpectedVersionNo is not >= 0 || request.Fields is not null || request.Sections is not null ||
                request.Appearance is not null || request.Branch is not null || request.Header is not null || versionId == Guid.Empty)
                return Invalid<AqQuestionDraft>("Supply a publication and the expected draft revision without editable fields.");

            SurveyQuestionDraft draft;
            if (forTarget)
            {
                var owner = await RequireTargetAsync(ownerId, EditQuestions, token);
                if (!owner.IsSuccess)
                    return Failure<AqQuestionDraft>(owner.ErrorDetail!);
                var current = await CurrentPublicationAsync(owner.Value.Target, token);
                var publication = await store.FindPublishedAdditionalVersionAsync(ownerId, versionId, token,
                    includePrepared: current?.PublicBranchGraphVersionId is not null);
                if (publication is null)
                    return NotFound<AqQuestionDraft>();
                if (request.ExpectedVersionNo != 0 || await FindDraftAsync(ownerId, true, token) is not null)
                    return DraftConflict();

                draft = SurveyQuestionDraft.CreateFromPublication(owner.Value.Target, publication);
            }
            else
            {
                var owner = await RequireFormAsync(ownerId, token);
                if (!owner.IsSuccess)
                    return Failure<AqQuestionDraft>(owner.ErrorDetail!);
                var publication = await store.FindCommonVersionAsync(ownerId, versionId, token);
                if (publication is null)
                    return NotFound<AqQuestionDraft>();
                if (request.ExpectedVersionNo != 0 || await FindDraftAsync(ownerId, false, token) is not null)
                    return DraftConflict();

                draft = SurveyQuestionDraft.CreateFromPublication(owner.Value!, publication);
            }

            await AddNewQuestionDraftAsync(ownerId, forTarget, draft, token);
            await AuditAsync(currentUser.UserId!.Value, forTarget ? "aq.target.draft.restore" : "aq.form.draft.restore",
                ownerId, token, new Dictionary<string, object?>
                {
                    ["sourceVersionId"] = versionId,
                    ["draftId"] = draft.Id,
                    ["draftRevision"] = draft.Revision
                });
            await InvalidateWorkspaceDraftAsync(ownerId, forTarget, token);
            return Success(ToDraft(draft));
        }, cancellationToken);

    private Task<Result<AqQuestionDraft>> ArchiveQuestionDraftAsync(
        Guid ownerId, bool forTarget, AqReplaceQuestionDraftRequest request, CancellationToken cancellationToken) =>
        store.WriteAsync(async token =>
        {
            var owner = await RequireDraftOwnerAsync(ownerId, forTarget, token);
            if (!owner.IsSuccess)
                return Failure<AqQuestionDraft>(owner.ErrorDetail!);
            if (!archivalPolicy.Enabled)
                return Conflict<AqQuestionDraft>("Draft archival is disabled.");
            if (request.ExpectedVersionNo is not > 0 || request.Fields is not null || request.Sections is not null ||
                request.Appearance is not null || request.Branch is not null || request.Header is not null || request.RestoreFromVersionId is not null)
                return Invalid<AqQuestionDraft>("Supply the expected revision of the draft to archive.");

            var draft = await FindDraftAsync(ownerId, forTarget, token);
            if (draft is null || draft.Revision != request.ExpectedVersionNo)
                return DraftConflict();

            draft.Archive(clock.UtcNow);
            await AuditAsync(currentUser.UserId!.Value, forTarget ? "aq.target.draft.archive" : "aq.form.draft.archive",
                ownerId, token, new Dictionary<string, object?>
                {
                    ["draftId"] = draft.Id,
                    ["draftRevision"] = draft.Revision
                });
            await InvalidateWorkspaceDraftAsync(ownerId, forTarget, token);
            return Success(ToDraft(null));
        }, cancellationToken);

    private async Task AddNewQuestionDraftAsync(Guid ownerId, bool forTarget, SurveyQuestionDraft draft, CancellationToken token)
    {
        // A new draft gets fresh draft and question revisions so an old editor
        // cannot accidentally update it using a revision from an archived draft.
        draft.AdvanceInitialRevisionPast(await store.LatestArchivedDraftRevisionAsync(ownerId, forTarget, token));
        store.Add(draft);
    }

    public async Task<Result<AqQuestionDraft>> UpdateDraftQuestionAsync(
        Guid ownerId, bool forTarget, AqUpdateDraftQuestionRequest request, CancellationToken cancellationToken)
    {
        // PostgreSQL can reject concurrent writes to the same draft row. A fresh
        // transaction still compares the question's expected version after retry.
        const int maxAttempts = 3;
        for (var attempt = 1; ; attempt++)
        {
            var result = await store.WriteAsync(async token =>
            {
                var owner = await RequireDraftOwnerAsync(ownerId, forTarget, token, allowOwnAuthor: true);
                if (!owner.IsSuccess)
                    return Failure<AqQuestionDraft>(owner.ErrorDetail!);
                if (request.ExpectedVersionNo is not > 0 || !TryDraftField(request.Field, out var field))
                {
                    return Invalid<AqQuestionDraft>("Supply the question key and its positive expected version.");
                }

                var draft = await FindDraftAsync(ownerId, forTarget, token);
                if (draft is null)
                    return DraftConflict();

                var previousRevision = draft.Revision;
                if (!draft.TryUpdateQuestion(field, request.ExpectedVersionNo.Value))
                    return DraftConflict();
                if (draft.Revision != previousRevision)
                {
                    await AuditDraftRevisionAsync(ownerId, forTarget, draft.Revision, token);
                    await InvalidateWorkspaceDraftAsync(ownerId, forTarget, token);
                }

                return Success(ToDraft(draft));
            }, cancellationToken);

            if (result.ErrorDetail?.Code != "ConcurrentModification" || attempt == maxAttempts)
                return result;
        }
    }

    private async Task<Result<SurveyQuestionDraft>> RequireDraftOwnerAsync(
        Guid ownerId, bool forTarget, CancellationToken cancellationToken, bool allowOwnAuthor = false)
    {
        if (forTarget)
        {
            var target = await RequireTargetAsync(ownerId, EditQuestions, cancellationToken);
            return target.IsSuccess
                ? Success(SurveyQuestionDraft.Create(target.Value.Target))
                : Failure<SurveyQuestionDraft>(target.ErrorDetail!);
        }

        var form = await RequireFormAsync(ownerId, cancellationToken, allowOwnAuthor: allowOwnAuthor);
        return form.IsSuccess
            ? Success(SurveyQuestionDraft.Create(form.Value!))
            : Failure<SurveyQuestionDraft>(form.ErrorDetail!);
    }

    private Task<SurveyQuestionDraft?> FindDraftAsync(Guid ownerId, bool forTarget, CancellationToken cancellationToken) =>
        store.FindAsync<SurveyQuestionDraft>(
            draft => draft.ArchivedAtUtc == null &&
                (forTarget ? draft.SurveyTargetId == ownerId : draft.FormDefinitionId == ownerId), cancellationToken);

    private static bool TryDraftField(
        AqFormField? input, [System.Diagnostics.CodeAnalysis.NotNullWhen(true)] out SurveyField? field)
    {
        field = null;
        if (input is null || !TryWireEnum(input.Type, out SurveyFieldType type) ||
            input.Constraints?.SupportsChoiceOrder(type) == false)
            return false;

        var proposed = new SurveyField(input.FieldKey, input.Label, type, input.Required, input.Options ?? [], input.Constraints);
        if (!proposed.HasValidLabelTranslations())
            return false;
        field = proposed;
        return true;
    }

    private AqQuestionDraft ToDraft(SurveyQuestionDraft? draft) =>
        draft is null
            ? new AqQuestionDraft(0, [], archivalPolicy.Enabled)
            : new AqQuestionDraft(draft.Revision, draft.ReadQuestions().Select(question =>
            {
                var field = question.Field;
                return new AqDraftQuestion(
                    new AqFormField(field.FieldKey, field.Label, Wire(field.Type), field.Required, field.Options, field.Constraints),
                    question.VersionNo);
            }).ToArray(), archivalPolicy.Enabled, draft.ReadSections() is { Count: > 0 } sections ? sections : null,
            draft.ReadPublicThemePreset() is { } preset ? Wire(preset) : null,
            draft.ReadBranchRules() is { } rules ? new AqDraftBranchChange(AqDraftBranchDecimals.ToWire(rules)) : null,
            draft.ReadCustomTheme() is { } theme ? ToDraftTheme(theme) : null,
            Header: draft.ReadHeader() is { } header ? ToDraftHeader(header) : null);

    private static AqDraftHeader ToDraftHeader(SurveyQuestionDraft.SurveyDraftHeader header) =>
        new(new AqDraftHeaderSelection(header.Asset.FileObjectId, header.VersionId, header.Asset.IsDecorative,
            header.Asset.AlternativeText, header.Asset.Crop is { } crop
                ? new AqDraftHeaderCrop(crop.Left, crop.Top, crop.Width, crop.Height) : null,
            Wire(header.Asset.Placement)), header.Asset.ContentSha256);

    private static AqCustomDraftTheme ToDraftTheme(FormDesignTheme theme) =>
        new(theme.Background.ToString(), theme.Text.ToString(), theme.ActionBackground.ToString(),
            theme.ActionText.ToString(), Wire(theme.Mode), Wire(theme.Font), Wire(theme.Radius), Wire(theme.Spacing));

    private static bool TryReadCustomTheme(AqCustomDraftTheme input, out FormDesignTheme? theme)
    {
        theme = null;
        if (!TryWireEnum(input.Mode, out FormDesignMode mode) || !TryWireEnum(input.Font, out FormDesignFont font) ||
            !TryWireEnum(input.Radius, out FormDesignRadius radius) || !TryWireEnum(input.Spacing, out FormDesignSpacing spacing))
            return false;
        try
        {
            theme = FormDesignSnapshot.Publish(null, null, null, new FormDesignLayer(
                FormDesignColor.Parse(input.Background), FormDesignColor.Parse(input.Text),
                FormDesignColor.Parse(input.ActionBackground), FormDesignColor.Parse(input.ActionText), mode, font, radius, spacing)).Theme;
            return true;
        }
        catch (Exception exception) when (exception is ArgumentException or InvalidOperationException)
        {
            return false;
        }
    }

    private async Task<Result<(IReadOnlyList<SurveyField> Fields, SurveyQuestionDraft? Draft)>> ResolvePublicationFieldsAsync(
        Guid ownerId, bool forTarget, AqPublishQuestionVersionRequest request, CancellationToken cancellationToken,
        bool supportsWorkspaceBranches = false)
    {
        var draft = await FindDraftAsync(ownerId, forTarget, cancellationToken);
        if (!supportsWorkspaceBranches && draft?.HasBranchRules() == true &&
            (request.ExpectedDraftRevision is null || draft.Revision == request.ExpectedDraftRevision))
        {
            return Conflict<(IReadOnlyList<SurveyField>, SurveyQuestionDraft?)>(
                "Clear the saved branch rules before publishing this draft as a linear survey.");
        }
        if (request.ExpectedDraftRevision is null && draft is null)
        {
            return TryFields(request, out var fields)
                ? Success((fields, (SurveyQuestionDraft?)null))
                : Invalid<(IReadOnlyList<SurveyField>, SurveyQuestionDraft?)>("Supply fields and a publish action.");
        }

        if (request.Action != "publish" || request.ExpectedDraftRevision is <= 0)
            return Invalid<(IReadOnlyList<SurveyField>, SurveyQuestionDraft?)>("Supply a positive draft revision and a publish action.");

        if (draft is null || draft.Revision != request.ExpectedDraftRevision)
        {
            return Failure<(IReadOnlyList<SurveyField>, SurveyQuestionDraft?)>(
                new("RowVersionConflict", "Reload and review the current draft before publication."));
        }

        IReadOnlyList<SurveyField> reviewed = draft.ReadQuestions().Select(question => question.Field).ToArray();
        SurveySections.Validate(draft.ReadSections(), reviewed, publishing: true);
        return Success((reviewed, (SurveyQuestionDraft?)draft));
    }

    private static Result<AqQuestionDraft> DraftConflict() =>
        Failure<AqQuestionDraft>(new("RowVersionConflict", "Reload the current draft before updating it."));

    private Task AuditDraftRevisionAsync(Guid ownerId, bool forTarget, long revision, CancellationToken token,
        AqDraftAppearanceChange? appearance = null)
    {
        var metadata = new Dictionary<string, object?> { ["draftRevision"] = revision };
        if (appearance is not null)
            metadata["publicThemePreset"] = appearance.PublicThemePreset;
        return AuditAsync(currentUser.UserId!.Value, forTarget ? "aq.target.draft.save" : "aq.form.draft.save", ownerId, token,
            metadata);
    }

    private Task AuditQuestionVersionAsync(Guid actor, string action, Guid versionId, Guid ownerId, int versionNumber,
        long? reviewedDraftRevision, CancellationToken token, FormDesignPreset? publicThemePreset = null)
    {
        if (reviewedDraftRevision is not { } revision)
            return AuditAsync(actor, action, versionId, token);
        var metadata = new Dictionary<string, object?>
        {
            ["ownerId"] = ownerId,
            ["publishedVersion"] = versionNumber,
            ["reviewedDraftRevision"] = revision
        };
        if (publicThemePreset is { } preset)
            metadata["publicThemePreset"] = Wire(preset);
        return AuditAsync(actor, action, versionId, token, metadata);
    }
}
