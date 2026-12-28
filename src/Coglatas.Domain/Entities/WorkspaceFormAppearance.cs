namespace Coglatas.Domain.Entities;

/// <summary>The resolved appearance and draft choice pinned to a Workspace question version.</summary>
public sealed record WorkspaceFormAppearance(FormDesignTheme Theme, FormDesignPreset? Preset, bool Custom)
{
    internal string WriteSnapshot() => SurveySchemaSnapshot.WritePart(Validate());

    internal static WorkspaceFormAppearance ReadSnapshot(string json) =>
        SurveySchemaSnapshot.ReadPart<WorkspaceFormAppearance>(json).Validate();

    private WorkspaceFormAppearance Validate()
    {
        ArgumentNullException.ThrowIfNull(Theme);
        if (Preset is { } preset && (Custom || !Enum.IsDefined(preset)))
            throw new ArgumentException("The Workspace appearance selection is invalid.");

        var validated = FormDesignSnapshot.Publish(null, null, null, Theme.AsLayer()).Theme;
        return this with { Theme = validated };
    }
}
