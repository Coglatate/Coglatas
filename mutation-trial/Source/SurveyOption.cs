using System.Text.Json.Serialization;

namespace Coglatas.Domain.Entities;

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record SurveyLabelTranslations(
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Ja = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? En = null)
{
    public bool IsValid() => (Ja is not null || En is not null) &&
        ValidLabel(Ja) && ValidLabel(En);

    private static bool ValidLabel(string? label) =>
        label is null || label.Length <= 1000 && !string.IsNullOrWhiteSpace(label) && !label.Contains('\0');
}

public sealed record SurveyOption(string OptionKey, string Label,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] SurveyLabelTranslations? LabelTranslations = null);
