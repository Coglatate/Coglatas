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
    public Guid? FormDefinitionId { get; private set; }
    public Guid? SurveyTargetId { get; private set; }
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
        draft.ReplaceQuestions(SurveySchemaSnapshot.ReadPart<SurveyField[]>(publication.SnapshotJson));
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
        [property: JsonIgnore] string? BranchRulesV1Json = null);
    private sealed record BranchDraftEnvelope([property: JsonRequired] int BranchDraftVersion,
        [property: JsonRequired] BranchDraftQuestions Questions, [property: JsonRequired] SurveySection[] Sections);
    private sealed record BranchDraftQuestions([property: JsonRequired] SurveyDraftQuestion[] Items,
        [property: JsonRequired] string RulesJson);

    private DraftContent ReadContent()
    {
        // Existing drafts persist a bare question array.
        if (QuestionsJson.TrimStart().StartsWith('['))
            return new DraftContent(JsonSerializer.Deserialize<SurveyDraftQuestion[]>(QuestionsJson)
                ?? throw new InvalidOperationException("The saved survey draft has no question payload."), []);

        using var document = JsonDocument.Parse(QuestionsJson);
        var payload = document.RootElement;
        if (payload.ValueKind == JsonValueKind.Object && payload.TryGetProperty(nameof(BranchDraftEnvelope.BranchDraftVersion), out _))
        {
            var branch = payload.Deserialize<BranchDraftEnvelope>();
            if (branch is not { BranchDraftVersion: CurrentBranchDraftVersion, Sections: { } sections,
                Questions: { Items: { } questions, RulesJson: { Length: > 0 } rules } })
                throw new InvalidOperationException("The saved survey draft has an unsupported branch payload.");
            return new DraftContent(questions, sections, BranchRulesV1Json: rules);
        }
        return payload.Deserialize<DraftContent>()
            ?? throw new InvalidOperationException("The saved survey draft has no question payload.");
    }

    public IReadOnlyList<SurveyDraftQuestion> ReadQuestions() => ReadContent().Questions;

    public IReadOnlyList<SurveySection> ReadSections() => ReadContent().Sections;

    public FormDesignPreset? ReadPublicThemePreset() => ReadContent().PublicThemePreset;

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
        if (SurveyTargetId is null || publicThemePreset is { } preset && !Enum.IsDefined(preset))
            throw new ArgumentException("Only survey target drafts can select a supported public theme preset.");
        var current = ReadContent();
        ReplaceQuestions(fields, sections, current with { PublicThemePreset = publicThemePreset }, current);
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
            branchRules = ValidateDraftRules(branchRules, updated, allowIncompleteCaptions: !replaceBranchRules);
        if (Revision > 0 && updated.SequenceEqual(previous) && sections.SequenceEqual(current.Sections) &&
            proposed.PublicThemePreset == current.PublicThemePreset && branchRules == current.BranchRulesV1Json)
            return;

        Store(new DraftContent(updated, sections.ToArray(), proposed.PublicThemePreset, branchRules));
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
            _ = ValidateDraftRules(content.BranchRulesV1Json, previous, allowIncompleteCaptions: true);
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
        // The object-valued Questions member makes earlier readers fail closed on branch drafts.
        if (content.BranchRulesV1Json is { } rules)
        {
            QuestionsJson = JsonSerializer.Serialize(new BranchDraftEnvelope(CurrentBranchDraftVersion,
                new BranchDraftQuestions(content.Questions, rules), content.Sections));
            return;
        }
        QuestionsJson = content.Sections.Length == 0 && content.PublicThemePreset is null
            ? JsonSerializer.Serialize(content.Questions)
            : JsonSerializer.Serialize(content);
    }

    private static string? ValidateDraftRules(string? json, IReadOnlyList<SurveyDraftQuestion> questions, bool allowIncompleteCaptions)
    {
        if (json is null)
            return null;
        try
        {
            var fields = questions.Select(question => allowIncompleteCaptions ? ProjectBranchValidationCaptions(question.Field) : question.Field).ToArray();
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
