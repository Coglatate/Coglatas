using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Coglatas.Domain.Entities;

/// <summary>Versioned branch metadata compiled against one composed set of published questions.</summary>
public sealed class SurveyBranchSnapshot
{
    private const int CurrentVersion = 1;
    private const int MaximumBytes = 64 * 1024;
    private const int MaximumQuestions = 400;
    private const int MaximumRulesPerQuestion = 16;
    private const int MaximumConditions = 1024;
    private static readonly JsonSerializerOptions Options = new(JsonSerializerDefaults.Web)
    {
        PropertyNameCaseInsensitive = false,
        AllowDuplicateProperties = false,
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        NumberHandling = JsonNumberHandling.Strict,
        MaxDepth = 28,
        Converters =
        {
            new JsonStringEnumConverter<ConditionKind>(JsonNamingPolicy.CamelCase, allowIntegerValues: false),
            new JsonStringEnumConverter<SurveyBranchComparison>(JsonNamingPolicy.CamelCase, allowIntegerValues: false),
            new JsonStringEnumConverter<SurveyBranchDestinationKind>(JsonNamingPolicy.CamelCase, allowIntegerValues: false),
        }
    };

    private readonly string _fieldSnapshot;
    private readonly IReadOnlyList<SurveyField> _fields;
    private readonly IReadOnlyList<SurveyBranchLayoutQuestion> _layout;

    private SurveyBranchSnapshot(string json, string fieldSnapshot, IReadOnlyList<SurveyField> fields,
        IReadOnlyList<SurveyBranchLayoutQuestion> layout)
    {
        Json = json;
        _fieldSnapshot = fieldSnapshot;
        _fields = fields;
        _layout = layout;
    }

    public string Json { get; }

    // Legacy snapshots can carry section metadata independently when none of the fields have section constraints.
    public static SurveyBranchSnapshot Read(string json, IReadOnlyList<SurveyField> fields) =>
        Read(json, fields, requireMatchingSections: false);

    public static SurveyBranchSnapshot ReadForReviewedDraft(string json, IReadOnlyList<SurveyField> fields) =>
        Read(json, fields, requireMatchingSections: true);

    internal SurveyBranchSnapshot AppendLinearFields(IReadOnlyList<SurveyField> additional)
    {
        SurveySections.ValidateDistinctComposition(_fields, additional);
        var definition = JsonSerializer.Deserialize<Definition>(Json, Options)
            ?? throw new InvalidOperationException("The reviewed branch layout is missing.");
        var questions = definition.Questions
            ?? throw new InvalidOperationException("The reviewed branch layout has no questions.");
        var appended = additional.Select(field => new Question(
            field.FieldKey, field.Constraints?.Section?.SectionKey, [], null));
        var combined = _fields.Concat(additional).ToArray();
        var layout = definition with { Questions = [.. questions, .. appended] };
        RequireInputBounds(Json, combined);
        return CompileLayout(layout, combined, requireMatchingSections: true, nameof(additional));
    }

    private static SurveyBranchSnapshot Read(string json, IReadOnlyList<SurveyField> fields, bool requireMatchingSections)
    {
        RequireInputBounds(json, fields);
        return CompileLayout(JsonSerializer.Deserialize<Definition>(json, Options), fields, requireMatchingSections, nameof(json));
    }

    internal static SurveyBranchSnapshot ReadDraftRules(string rulesJson, IReadOnlyList<SurveyField> fields, out string canonicalRules)
    {
        RequireInputBounds(rulesJson, fields);
        var rules = JsonSerializer.Deserialize<DraftRule?[]>(rulesJson, Options);
        if (rules is not { Length: > 0 } || rules.Length > fields.Count)
            throw new ArgumentException("Supply at least one branch rule source, or clear the saved rules.", nameof(rulesJson));

        var fieldKeys = fields.Select(field => field.FieldKey).ToHashSet(StringComparer.Ordinal);
        var bySource = new Dictionary<string, DraftRule>(StringComparer.Ordinal);
        foreach (var rule in rules)
        {
            if (rule?.FieldKey is not { } key || !fieldKeys.Contains(key) ||
                rule.Transitions is null || (rule.Transitions.Length == 0 && rule.Fallback is null) ||
                !bySource.TryAdd(key, rule))
                throw new ArgumentException("Each branch rule source must name a distinct existing question with a transition or fallback.",
                    nameof(rulesJson));
        }

        var questions = fields.Select(field =>
        {
            var rule = bySource.GetValueOrDefault(field.FieldKey);
            return new Question(field.FieldKey, field.Constraints?.Section?.SectionKey, rule?.Transitions ?? [], rule?.Fallback);
        }).ToArray();
        var snapshot = CompileLayout(new Definition(CurrentVersion, questions), fields, requireMatchingSections: true, nameof(rulesJson));
        canonicalRules = JsonSerializer.Serialize(bySource.Values.OrderBy(rule => rule.FieldKey, StringComparer.Ordinal), Options);
        return snapshot;
    }

    private static void RequireInputBounds(string json, IReadOnlyList<SurveyField> fields)
    {
        ArgumentNullException.ThrowIfNull(json);
        ArgumentNullException.ThrowIfNull(fields);
        if (Encoding.UTF8.GetByteCount(json) > MaximumBytes || fields.Count is 0 or > MaximumQuestions)
        {
            throw new ArgumentException("The branch snapshot exceeds its publication limits.");
        }

    }

    private static SurveyBranchSnapshot CompileLayout(Definition? definition, IReadOnlyList<SurveyField> fields,
        bool requireMatchingSections, string parameterName)
    {
        if (definition is not { Version: CurrentVersion } || definition.Questions is not { } questions ||
            questions.Length != fields.Count)
        {
            throw new ArgumentException("The branch snapshot version and question list must match the publication.", parameterName);
        }

        var fieldSnapshot = SurveySchemaSnapshot.Write(fields);
        var pinnedFields = SurveySchemaSnapshot.ReadPart<SurveyField[]>(fieldSnapshot);
        var matchSections = requireMatchingSections || pinnedFields.Any(field => field.Constraints?.Section is not null);
        var byKey = pinnedFields.ToDictionary(field => field.FieldKey, StringComparer.Ordinal);
        var remainingConditions = MaximumConditions;
        var layout = new SurveyBranchLayoutQuestion[questions.Length];
        for (var index = 0; index < questions.Length; index++)
        {
            var question = questions[index];
            if (question is null || question.FieldKey != pinnedFields[index].FieldKey ||
                question.Transitions is not { Length: <= MaximumRulesPerQuestion } rules)
            {
                throw new ArgumentException("A branch question or rule list does not match its published field.", parameterName);
            }
            if (matchSections && question.SectionKey != pinnedFields[index].Constraints?.Section?.SectionKey)
                throw new ArgumentException($"The branch section for '{question.FieldKey}' must match its field section.", parameterName);

            var transitions = new SurveyBranchTransition[rules.Length];
            for (var ruleIndex = 0; ruleIndex < rules.Length; ruleIndex++)
            {
                var rule = rules[ruleIndex] ?? throw new ArgumentException("A branch transition is missing.", parameterName);
                transitions[ruleIndex] = new SurveyBranchTransition(
                    Compile(rule.Condition, byKey, ref remainingConditions), Resolve(rule.Destination));
            }

            layout[index] = new SurveyBranchLayoutQuestion(question.FieldKey, question.SectionKey, transitions,
                question.Fallback is { } fallback ? Resolve(fallback) : null);
        }

        SurveyBranchLayout.Validate(layout);
        ValidateDisjointTransitions(layout);
        var canonical = JsonSerializer.Serialize(definition, Options);
        if (Encoding.UTF8.GetByteCount(canonical) > MaximumBytes)
        {
            throw new ArgumentException("The canonical branch snapshot exceeds its publication limit.", parameterName);
        }

        return new SurveyBranchSnapshot(canonical, fieldSnapshot, pinnedFields, layout);
    }

    private static void ValidateDisjointTransitions(IEnumerable<SurveyBranchLayoutQuestion> layout)
    {
        foreach (var question in layout)
        {
            var transitions = question.Transitions;
            for (var first = 0; first < transitions.Count; first++)
            {
                for (var second = first + 1; second < transitions.Count; second++)
                {
                    if (!SurveyBranchCondition.AreProvablyDisjoint(
                            transitions[first].Condition, transitions[second].Condition))
                    {
                        throw new ArgumentException(
                            $"Transitions {first + 1} and {second + 1} for '{question.FieldKey}' are not provably disjoint.");
                    }
                }
            }
        }
    }

    public SurveyBranchPathResult ValidateAnswers(IReadOnlyDictionary<string, JsonElement> answers) =>
        SurveyBranchPath.ValidateAnswers(_fields, _layout, answers);

    internal string WriteDraftRules()
    {
        var definition = JsonSerializer.Deserialize<Definition>(Json, Options)
            ?? throw new InvalidOperationException("The published branch layout is missing.");
        var rules = definition.Questions!.OfType<Question>()
            .Where(question => question.Transitions is { Length: > 0 } || question.Fallback is not null)
            .OrderBy(question => question.FieldKey, StringComparer.Ordinal)
            .Select(question => new DraftRule(question.FieldKey, question.Transitions, question.Fallback));
        return JsonSerializer.Serialize(rules, Options);
    }

    internal void RequirePublishedFields(IReadOnlyList<SurveyField> fields)
    {
        if (!string.Equals(_fieldSnapshot, SurveySchemaSnapshot.Write(fields), StringComparison.Ordinal))
        {
            throw new ArgumentException("The branch snapshot is bound to different published fields.", nameof(fields));
        }
    }

    private static SurveyBranchCondition Compile(Condition? condition,
        IReadOnlyDictionary<string, SurveyField> fields, ref int remainingConditions)
    {
        if (condition is null || remainingConditions-- == 0)
        {
            throw new ArgumentException("The branch condition is missing or exceeds the publication limit.");
        }

        if (condition is { Kind: ConditionKind.Comparison, Children: null, FieldKey: { } fieldKey } &&
            fields.TryGetValue(fieldKey, out var field) &&
            condition.Comparison is { } comparison)
        {
            if (condition.Operand is { ValueKind: JsonValueKind.Number } number && number.TryGetDecimal(out var numeric))
            {
                using var normalized = JsonDocument.Parse(numeric.ToString("G29", CultureInfo.InvariantCulture));
                condition.Operand = normalized.RootElement.Clone();
            }
            return SurveyBranchCondition.Compare(field, comparison, condition.Operand);
        }

        if (condition.Kind is not (ConditionKind.All or ConditionKind.Any) || condition.FieldKey is not null ||
            condition.Comparison is not null || condition.Operand is not null || condition.Children is not { Length: > 0 } children)
        {
            throw new ArgumentException("A branch condition has invalid fields or a missing comparison.");
        }

        var compiled = new SurveyBranchCondition[children.Length];
        for (var index = 0; index < children.Length; index++)
        {
            compiled[index] = Compile(children[index], fields, ref remainingConditions);
        }
        return condition.Kind == ConditionKind.All ? SurveyBranchCondition.All(compiled) : SurveyBranchCondition.Any(compiled);
    }

    private static SurveyBranchDestination Resolve(Destination? destination) => destination switch
    {
        { Kind: SurveyBranchDestinationKind.Question, Key: { } key } => SurveyBranchDestination.Question(key),
        { Kind: SurveyBranchDestinationKind.Section, Key: { } key } => SurveyBranchDestination.Section(key),
        { Kind: SurveyBranchDestinationKind.Complete, Key: null } => SurveyBranchDestination.Complete,
        _ => throw new ArgumentException("A branch destination is invalid."),
    };

    private enum ConditionKind { Comparison, All, Any }

    private sealed record Definition([property: JsonRequired] int Version, [property: JsonRequired] Question?[]? Questions);
    [method: JsonConstructor]
    private sealed record DraftRule([property: JsonRequired] string FieldKey,
        [property: JsonRequired] Transition?[]? Transitions, Destination? Fallback);
    private sealed record Question([property: JsonRequired] string FieldKey, string? SectionKey,
        [property: JsonRequired] Transition?[]? Transitions, Destination? Fallback);
    [method: JsonConstructor]
    private sealed record Transition([property: JsonRequired] Condition? Condition,
        [property: JsonRequired] Destination? Destination);
    [method: JsonConstructor]
    private sealed record Destination([property: JsonRequired] SurveyBranchDestinationKind Kind, string? Key);

    [method: JsonConstructor]
    private sealed record Condition([property: JsonRequired] ConditionKind Kind, string? FieldKey,
        SurveyBranchComparison? Comparison, Condition?[]? Children)
    {
        public JsonElement? Operand { get; set; }
    }
}
