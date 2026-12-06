namespace Coglatas.Domain.Entities;

public sealed record SurveySection(string SectionKey, string Label, SurveyLabelTranslations? LabelTranslations = null);

public static class SurveySections
{
    // An unsectioned opening block may be followed by ordered, contiguous sections.
    public static IReadOnlyList<SurveySection> FromFields(IEnumerable<SurveyField> fields) =>
        fields.Select(field => field.Constraints?.Section).OfType<SurveySection>().Distinct().ToArray();

    public static void ValidateDistinctComposition(IEnumerable<SurveyField> common, IEnumerable<SurveyField> supplemental)
    {
        var commonKeys = FromFields(common).Select(section => section.SectionKey);
        var supplementalKeys = FromFields(supplemental).Select(section => section.SectionKey);
        if (commonKeys.Intersect(supplementalKeys, StringComparer.Ordinal).Any())
            throw new ArgumentException("A section key cannot be shared by the common and presentation-specific versions.");
    }

    public static void Validate(IReadOnlyList<SurveySection?> sections, IEnumerable<SurveyField> fields, bool publishing)
    {
        if (sections.Count > 200)
            throw new ArgumentException("The survey exceeds the supported section count.");

        var indices = new Dictionary<string, int>(StringComparer.Ordinal);
        for (var index = 0; index < sections.Count; index++)
        {
            var section = sections[index];
            if (section is null || string.IsNullOrWhiteSpace(section.SectionKey) || section.SectionKey.Length > 128 ||
                section.SectionKey.Contains('\0') || !ValidLabel(section.Label, publishing) ||
                section.LabelTranslations?.IsValid() == false || !indices.TryAdd(section.SectionKey, index))
                throw new ArgumentException("Each section needs a distinct key and valid labels.");
        }

        var previous = -1;
        var used = new HashSet<int>();
        foreach (var field in fields)
        {
            if (field.Constraints?.Section is not { } section)
            {
                if (previous >= 0)
                    throw new ArgumentException("Place unsectioned questions before named sections.");
                continue;
            }

            if (string.IsNullOrEmpty(section.SectionKey) || !indices.TryGetValue(section.SectionKey, out var index) ||
                index < previous || section != sections[index])
                throw new ArgumentException("Questions must follow their existing sections in section order.");

            previous = index;
            used.Add(index);
        }

        if (publishing && used.Count != sections.Count)
            throw new ArgumentException("Every published section needs at least one question.");
    }

    private static bool ValidLabel(string? label, bool publishing) =>
        label is { Length: <= 1000 } && !label.Contains('\0') && (!publishing || !string.IsNullOrWhiteSpace(label));
}
