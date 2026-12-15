using System.Text.Json;
using System.Text.Json.Serialization;
using Coglatas.Domain.Common;
using Coglatas.Domain.Enums;

namespace Coglatas.Domain.Entities;

public sealed record SurveyDraftQuestion(SurveyField Field, long VersionNo);

public sealed class SurveyQuestionDraft : Entity, ITenantEntity
{
    private const int MaximumQuestions = 200;
    private const int MaximumOptions = 100;
    private const int CurrentBranchDraftVersion = 1;
    private const int BranchAndAppearanceDraftVersion = 2;

    private SurveyQuestionDraft() { }

    public Guid TenantId { get; private init; }
    Guid ITenantEntity.TenantId
    {
        get => TenantId;
        set
        {
            if (value != TenantId)
                throw new InvalidOperationException("Tenant identity is immutable.");
        }
    }
    public Guid? FormDefinitionId { get; private init; }
    public Guid? SurveyTargetId { get; private init; }
    public long Revision { get; private set; }
    public DateTimeOffset? ArchivedAtUtc { get; private set; }
    public string QuestionsJson { get; private set; } = "[]";

    public static SurveyQuestionDraft Create(FormDefinition form) =>
        new() { TenantId = form.TenantId, FormDefinitionId = form.Id };

    public static SurveyQuestionDraft Create(SurveyTarget target) =>
        new() { TenantId = target.TenantId, SurveyTargetId = target.Id };

    public static SurveyQuestionDraft CreateFromPublication(FormDefinition form, FormVersion publication)
    {
        if (form.Purpose != FormPurpose.Survey || publication.TenantId != form.TenantId ||
            publication.FormDefinitionId != form.Id)
        {
            throw new ArgumentException("The publication must belong to the Survey form.", nameof(publication));
        }

        var draft = Create(form);
        var fields = SurveySchemaSnapshot.ReadPart<SurveyField[]>(publication.SnapshotJson);
        var appearance = publication.ReadWorkspaceAppearance();
        if (publication.ReadWorkspaceBranches() is { } branches)
        {
            var current = draft.ReadContent();
            var restored = current with
            {
                PublicThemePreset = appearance?.Preset,
                CustomTheme = appearance?.Custom == true ? ValidateCustomTheme(appearance.Theme) : null,
                BranchRulesV1Json = branches.WriteDraftRules()
            };
            draft.ReplaceQuestions(fields, null, restored, current, replaceBranchRules: true);
            return draft;
        }
        if (appearance?.Custom == true)
            draft.ReplaceQuestionsAndCustomTheme(fields, null, appearance.Theme);
        else if (appearance?.Preset is { } preset)
            draft.ReplaceQuestions(fields, null, preset);
        else
            draft.ReplaceQuestions(fields);
        return draft;
    }

    public static SurveyQuestionDraft CreateFromPublication(SurveyTarget target, TargetQuestionSetVersion publication)
    {
        if (publication.TenantId != target.TenantId || publication.SurveyTargetId != target.Id)
            throw new ArgumentException("The publication must belong to the Survey target.", nameof(publication));

        var draft = Create(target);
        draft.ReplaceQuestions(SurveySchemaSnapshot.ReadPart<SurveyField[]>(publication.SnapshotJson));
        return draft;
    }

    private sealed record DraftContent(SurveyDraftQuestion[] Questions, SurveySection[] Sections,
        [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] FormDesignPreset? PublicThemePreset = null,
        [property: JsonIgnore] string? BranchRulesV1Json = null,
        [property: JsonIgnore] FormDesignTheme? CustomTheme = null,
        [property: JsonIgnore] SurveyDraftHeader? Header = null);
    public sealed record SurveyDraftHeader(Guid VersionId, FormDesignAsset Asset);
    // An object-valued Questions member also blocks historical question writers from dropping the proposal.
    private static readonly JsonSerializerOptions ThemeDraftStorage = new()
    {
        RespectRequiredConstructorParameters = true,
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
    };
    private sealed record ThemeDraftEnvelope([property: JsonRequired] int ThemeDraftVersion,
        [property: JsonRequired] ThemeDraftQuestions Questions, [property: JsonRequired] SurveySection[] Sections);
    private sealed record ThemeDraftQuestions([property: JsonRequired] SurveyDraftQuestion[] Items,
        [property: JsonRequired] FormDesignTheme Theme);
    private sealed record HeaderDraftEnvelope([property: JsonRequired] int HeaderDraftVersion,
        [property: JsonRequired] HeaderDraftQuestions Questions, [property: JsonRequired] SurveySection[] Sections);
    private sealed record HeaderDraftQuestions([property: JsonRequired] SurveyDraftQuestion[] Items,
        [property: JsonRequired] StoredDraftHeader? Header, string? RulesJson, FormDesignPreset? PublicThemePreset,
        FormDesignTheme? CustomTheme);
    private sealed record StoredDraftHeader(Guid VersionId, FormDesignAsset? Asset);
    private sealed record BranchDraftEnvelope([property: JsonRequired] int BranchDraftVersion,
        [property: JsonRequired] BranchDraftQuestions Questions, [property: JsonRequired] SurveySection[] Sections);
    private sealed record BranchDraftQuestions([property: JsonRequired] SurveyDraftQuestion[] Items,
        [property: JsonRequired] string RulesJson,
        [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] FormDesignPreset? PublicThemePreset = null,
        [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] FormDesignTheme? CustomTheme = null);

    private DraftContent ReadContent()
    {
        // Existing drafts persist a bare question array.
        if (QuestionsJson.TrimStart().StartsWith('['))
            return new DraftContent(JsonSerializer.Deserialize<SurveyDraftQuestion[]>(QuestionsJson)
                ?? throw new InvalidOperationException("The saved survey draft has no question payload."), []);

        using var document = JsonDocument.Parse(QuestionsJson);
        var payload = document.RootElement;
        if (payload.ValueKind == JsonValueKind.Object && payload.TryGetProperty(nameof(HeaderDraftEnvelope.HeaderDraftVersion), out _))
        {
            var design = payload.Deserialize<HeaderDraftEnvelope>(ThemeDraftStorage);
            if (design is not { HeaderDraftVersion: 1, Sections: { } sections, Questions: { Items: { } questions,
                Header: { Asset: var asset } header } } || header.VersionId == Guid.Empty || asset is null)
                throw new InvalidOperationException("The saved survey draft has an unsupported header.");
            var assets = design.Questions;
            return new DraftContent(questions, sections, assets.PublicThemePreset, assets.RulesJson,
                assets.CustomTheme is { } theme ? ValidateCustomTheme(theme) : null, new SurveyDraftHeader(header.VersionId, asset));
        }
        if (payload.ValueKind == JsonValueKind.Object && payload.TryGetProperty(nameof(BranchDraftEnvelope.BranchDraftVersion), out _))
        {
            var branch = payload.Deserialize<BranchDraftEnvelope>();
            if (branch is not { BranchDraftVersion: CurrentBranchDraftVersion or BranchAndAppearanceDraftVersion, Sections: { } sections,
                Questions: { Items: { } questions, RulesJson: { Length: > 0 } rules } })
                throw new InvalidOperationException("The saved survey draft has an unsupported branch payload.");
            var selection = branch.Questions;
            if (branch.BranchDraftVersion == CurrentBranchDraftVersion &&
                (selection.PublicThemePreset is not null || selection.CustomTheme is not null))
                throw new InvalidOperationException("The saved survey draft has an unsupported branch appearance.");
            return new DraftContent(questions, sections, selection.PublicThemePreset, rules,
                selection.CustomTheme is { } custom ? ValidateCustomTheme(custom) : null);
        }
        if (payload.ValueKind == JsonValueKind.Object && payload.TryGetProperty(nameof(ThemeDraftEnvelope.ThemeDraftVersion), out _))
        {
            var design = payload.Deserialize<ThemeDraftEnvelope>(ThemeDraftStorage);
            if (design is not { ThemeDraftVersion: 1, Sections: { } sections,
                Questions: { Items: { } questions, Theme: { } theme } })
                throw new InvalidOperationException("The saved survey draft has an unsupported custom theme.");
            return new DraftContent(questions, sections, CustomTheme: ValidateCustomTheme(theme));
        }
        return payload.Deserialize<DraftContent>()
            ?? throw new InvalidOperationException("The saved survey draft has no question payload.");
    }

    public IReadOnlyList<SurveyDraftQuestion> ReadQuestions() => ReadContent().Questions;

    public IReadOnlyList<SurveySection> ReadSections() => ReadContent().Sections;

    public FormDesignPreset? ReadPublicThemePreset() => ReadContent().PublicThemePreset;

    public FormDesignTheme? ReadCustomTheme() => ReadContent().CustomTheme;
    public SurveyDraftHeader? ReadHeader() => ReadContent().Header;

    public JsonElement? ReadBranchRules() => ReadContent().BranchRulesV1Json is { } json
        ? JsonSerializer.Deserialize<JsonElement>(json)
        : null;

    public SurveyBranchSnapshot? CompileSavedBranchRules() => ReadContent() is { BranchRulesV1Json: { } json } content
        ? SurveyBranchSnapshot.ReadDraftRules(json, content.Questions.Select(question => question.Field).ToArray(), out _)
        : null;

    public bool HasBranchRules() => ReadContent().BranchRulesV1Json is not null;

    public void ReplaceQuestions(IReadOnlyList<SurveyField?> fields, IReadOnlyList<SurveySection>? sections = null)
    {
        var current = ReadContent();
        ReplaceQuestions(fields, sections, current, current);
    }

    public void ReplaceQuestions(IReadOnlyList<SurveyField?> fields, IReadOnlyList<SurveySection>? sections,
        FormDesignPreset? publicThemePreset)
    {
        if (publicThemePreset is { } preset && !Enum.IsDefined(preset))
            throw new ArgumentException("Select a supported public theme preset.");
        var current = ReadContent();
        ReplaceQuestions(fields, sections, current with { PublicThemePreset = publicThemePreset, CustomTheme = null }, current);
    }

    public void ReplaceQuestionsAndCustomTheme(IReadOnlyList<SurveyField?> fields, IReadOnlyList<SurveySection>? sections,
        FormDesignTheme theme)
    {
        var current = ReadContent();
        ReplaceQuestions(fields, sections, current with { PublicThemePreset = null, CustomTheme = ValidateCustomTheme(theme) }, current);
    }

    private static FormDesignTheme ValidateCustomTheme(FormDesignTheme theme) =>
        FormDesignSnapshot.Publish(null, null, null, theme.AsLayer()).Theme;

    public void ReplaceQuestionsAndHeader(IReadOnlyList<SurveyField?> fields, IReadOnlyList<SurveySection>? sections,
        SurveyDraftHeader? header, bool replaceTheme = false, FormDesignPreset? preset = null, FormDesignTheme? theme = null)
    {
        if ((FormDefinitionId is null && SurveyTargetId is null) || header?.VersionId == Guid.Empty)
            throw new ArgumentException("A survey draft header requires an owning survey and an exact image version.");
        var current = ReadContent();
        if (preset is { } selected && !Enum.IsDefined(selected))
            throw new ArgumentException("Select a supported public theme preset.");
        var proposed = replaceTheme
            ? current with { PublicThemePreset = preset, CustomTheme = theme is null ? null : ValidateCustomTheme(theme) }
            : current;
        ReplaceQuestions(fields, sections, proposed with { Header = header }, current);
    }

    public void ReplaceQuestionsAndBranchRules(IReadOnlyList<SurveyField?> fields,
        IReadOnlyList<SurveySection>? sections, JsonElement? rules)
    {
        if (FormDefinitionId is null || rules is { ValueKind: not JsonValueKind.Array })
            throw new ArgumentException("Only common survey drafts support a branch rule list.");
        var current = ReadContent();
        ReplaceQuestions(fields, sections, current with { BranchRulesV1Json = rules?.GetRawText() }, current, replaceBranchRules: true);
    }

    private void ReplaceQuestions(IReadOnlyList<SurveyField?> fields, IReadOnlyList<SurveySection>? sections,
        DraftContent proposed, DraftContent current, bool replaceBranchRules = false)
    {
        ArgumentNullException.ThrowIfNull(fields);
        if (fields.Count > MaximumQuestions)
            throw new ArgumentException("The draft exceeds the supported question count.");

        var keys = new HashSet<string>(StringComparer.Ordinal);
        var previous = current.Questions;
        var byKey = previous.Select((question, index) => (question, index))
            .ToDictionary(entry => entry.question.Field.FieldKey, StringComparer.Ordinal);
        var nextRevision = checked(Revision + 1);
        var updated = fields.Select((field, index) =>
        {
            ArgumentNullException.ThrowIfNull(field);
            Validate(field);
            if (!keys.Add(field.FieldKey))
                throw new ArgumentException("The draft requires distinct question keys.");
            if (!byKey.TryGetValue(field.FieldKey, out var existing))
                return new SurveyDraftQuestion(field, nextRevision);
            return existing.index == index && Equivalent(existing.question.Field, field)
                ? existing.question
                : new SurveyDraftQuestion(field, nextRevision);
        }).ToArray();
        sections ??= SurveySections.FromFields(updated.Select(question => question.Field));
        SurveySections.Validate(sections, updated.Select(question => question.Field), publishing: false);
        var remainingSections = sections.Select(section => section.SectionKey).ToHashSet(StringComparer.Ordinal);
        if (previous.Any(question => question.Field.Constraints?.Section is { } section
            && !remainingSections.Contains(section.SectionKey) && !keys.Contains(question.Field.FieldKey)))
        {
            throw new ArgumentException("Move the questions out of a section before removing it.");
        }

        var branchRules = proposed.BranchRulesV1Json;
        if (branchRules is not null && (replaceBranchRules || previous.Length != updated.Length ||
            previous.Zip(updated).Any(pair => !HasSameBranchFieldContract(pair.First.Field, pair.Second.Field))))
            branchRules = ValidateDraftRules(branchRules, updated);
        if (Revision > 0 && updated.SequenceEqual(previous) && sections.SequenceEqual(current.Sections) &&
            proposed.PublicThemePreset == current.PublicThemePreset && proposed.CustomTheme == current.CustomTheme &&
            proposed.Header == current.Header &&
            branchRules == current.BranchRulesV1Json)
            return;

        Store(proposed with { Questions = updated, Sections = sections.ToArray(), BranchRulesV1Json = branchRules });
    }

    public bool TryUpdateQuestion(SurveyField field, long expectedVersionNo)
    {
        Validate(field);
        var content = ReadContent();
        var previous = content.Questions;
        var index = Array.FindIndex(previous, question => question.Field.FieldKey == field.FieldKey);
        if (index < 0 || previous[index].VersionNo != expectedVersionNo)
            return false;
        // Question PATCH cannot move a question or modify its section's definition.
        var section = previous[index].Field.Constraints?.Section;
        if (section != field.Constraints?.Section)
        {
            if (field.Constraints?.Section is not null)
                throw new ArgumentException("Use a structural draft edit to change a question section.");
            field = field with { Constraints = (field.Constraints ?? new SurveyFieldConstraints()) with { Section = section } };
        }
        if (Equivalent(previous[index].Field, field))
            return true;

        var validateBranchRules = content.BranchRulesV1Json is not null && !HasSameBranchFieldContract(previous[index].Field, field);
        previous[index] = new SurveyDraftQuestion(field, checked(Revision + 1));
        if (validateBranchRules)
            _ = ValidateDraftRules(content.BranchRulesV1Json, previous);
        Store(content);
        return true;
    }

    public void AdvancePublicationRevision() => Revision = checked(Revision + 1);

    public void Archive(DateTimeOffset archivedAt)
    {
        if (ArchivedAtUtc is not null)
            throw new InvalidOperationException("The question draft is already archived.");

        ArchivedAtUtc = archivedAt.ToUniversalTime();
    }

    public void AdvanceInitialRevisionPast(long previousRevision)
    {
        if (Revision != 1 || ArchivedAtUtc is not null || previousRevision < 0)
            throw new InvalidOperationException("Only a new question draft can start after an archived revision.");
        if (previousRevision == 0)
            return;

        var revision = checked(previousRevision + 1);
        var content = ReadContent();
        WriteContent(content with { Questions = content.Questions.Select(question => question with { VersionNo = revision }).ToArray() });
        Revision = revision;
    }

    private void Store(DraftContent content)
    {
        WriteContent(content);
        Revision = checked(Revision + 1);
    }

    private void WriteContent(DraftContent content)
    {
        if (content.Header is { } header)
        {
            QuestionsJson = JsonSerializer.Serialize(new HeaderDraftEnvelope(1,
                new HeaderDraftQuestions(content.Questions, new StoredDraftHeader(header.VersionId, header.Asset), content.BranchRulesV1Json,
                    content.PublicThemePreset, content.CustomTheme), content.Sections));
            return;
        }
        // The object-valued Questions member makes earlier readers fail closed on branch drafts.
        if (content.BranchRulesV1Json is { } rules)
        {
            var version = content.PublicThemePreset is null && content.CustomTheme is null
                ? CurrentBranchDraftVersion : BranchAndAppearanceDraftVersion;
            QuestionsJson = JsonSerializer.Serialize(new BranchDraftEnvelope(version,
                new BranchDraftQuestions(content.Questions, rules, content.PublicThemePreset, content.CustomTheme), content.Sections));
            return;
        }
        if (content.CustomTheme is { } theme)
        {
            QuestionsJson = JsonSerializer.Serialize(new ThemeDraftEnvelope(1,
                new ThemeDraftQuestions(content.Questions, theme), content.Sections));
            return;
        }
        QuestionsJson = content.Sections.Length == 0 && content.PublicThemePreset is null
            ? JsonSerializer.Serialize(content.Questions)
            : JsonSerializer.Serialize(content);
    }

    private static string? ValidateDraftRules(string? json, IReadOnlyList<SurveyDraftQuestion> questions)
    {
        if (json is null)
            return null;
        try
        {
            var fields = questions.Select(question => ProjectBranchValidationCaptions(question.Field)).ToArray();
            _ = SurveyBranchSnapshot.ReadDraftRules(json, fields, out var canonical);
            return canonical;
        }
        catch (JsonException exception)
        {
            throw new ArgumentException("The branch rule list is malformed or uses an unsupported rule.", nameof(json), exception);
        }
    }

    private static SurveyField ProjectBranchValidationCaptions(SurveyField field) =>
        field with
        {
            Label = string.IsNullOrWhiteSpace(field.Label) ? field.FieldKey : field.Label,
            Options = field.Options.Select(option => string.IsNullOrWhiteSpace(option.Label)
                ? option with { Label = option.OptionKey }
                : option).ToArray()
        };

    private static bool HasSameBranchFieldContract(SurveyField previous, SurveyField next) =>
        previous.Constraints?.Section?.SectionKey == next.Constraints?.Section?.SectionKey &&
        previous.Constraints?.ChoiceOrderVersion == next.Constraints?.ChoiceOrderVersion &&
        FormFieldDefinition.HasSameAnswerContract(previous, next);

    private static bool Equivalent(SurveyField previous, SurveyField field) =>
        previous.Label == field.Label && previous.Type == field.Type && previous.Required == field.Required
        && previous.Constraints == field.Constraints && previous.Options.SequenceEqual(field.Options);

    private static void Validate(SurveyField field)
    {
        // Drafts may contain incomplete labels and constraints while an editor is typing.
        ArgumentNullException.ThrowIfNull(field.Options);
        if (!ValidKey(field.FieldKey) || !ValidLabel(field.Label) || !Enum.IsDefined(field.Type) ||
            field.Options.Count > MaximumOptions || field.Options.Any(option => !ValidOption(option)) ||
            field.Options.Select(option => option.OptionKey).Distinct(StringComparer.Ordinal).Count() != field.Options.Count)
        {
            throw new ArgumentException("The draft question exceeds the supported shape or has an invalid key.");
        }
    }

    private static bool ValidOption(SurveyOption? option) =>
        option is not null && ValidKey(option.OptionKey) && ValidLabel(option.Label);

    private static bool ValidKey(string? key) =>
        !string.IsNullOrWhiteSpace(key) && key.Length <= 128 && !key.Contains('\0');

    private static bool ValidLabel(string? label) =>
        label is { Length: <= 1000 } && !label.Contains('\0');
}
