using System.Text.Json.Serialization;

namespace Coglatas.Domain.Entities;

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record WorkspaceSurveyContentSettings(string DefaultLanguage, string? InstructionsJa = null, string? InstructionsEn = null)
{
    public WorkspaceSurveyContentSettings Normalize()
    {
        if (DefaultLanguage is not ("ja" or "en"))
            throw new ArgumentException("The default content language must be Japanese or English.", nameof(DefaultLanguage));

        return this with { InstructionsJa = NormalizeInstructions(InstructionsJa), InstructionsEn = NormalizeInstructions(InstructionsEn) };
    }

    private static string? NormalizeInstructions(string? instructions)
    {
        if (instructions is { Length: > 4000 } ||
            instructions?.Any(character => char.IsControl(character) && character is not ('\r' or '\n' or '\t')) == true)
            throw new ArgumentException("Translated instructions must contain at most 4000 characters.", nameof(instructions));

        return string.IsNullOrWhiteSpace(instructions) ? null : instructions.Trim().ReplaceLineEndings("\n");
    }
}

public sealed record WorkspaceSurveyContentPatch(
    long ExpectedVersionNo,
    WorkspaceSurveyContentPatch.ConfirmationChange? Confirmation,
    WorkspaceSurveyContentPatch.LocalizationChange? Localization)
{
    public sealed record ConfirmationChange(string? Message);
    public sealed record LocalizationChange(WorkspaceSurveyContentSettings? Settings);
}

public sealed record WorkspaceSurveyLocalizedContent(
    string DefaultLanguage, string? DefaultInstructions, string? InstructionsJa, string? InstructionsEn);
