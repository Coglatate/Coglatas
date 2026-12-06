using System.Text.Json;
using System.Text.Json.Serialization;
using Coglatas.Application.Common;
using Coglatas.Domain.Entities;

namespace Coglatas.Application.Forms.SurveyManagement;

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record AqAppearanceOverridesWrite(
    [property: JsonRequired] long ExpectedRevision,
    [property: JsonRequired] IReadOnlyDictionary<string, string>? Overrides);

public sealed record AqEventAppearance(long Revision, IReadOnlyDictionary<string, string> Overrides);

public sealed record AqInheritedTargetAppearance(
    long TargetVersionNo, long EventAppearanceRevision, long WorkspaceAppearanceRevision, IReadOnlyDictionary<string, string> Tokens,
    IReadOnlyDictionary<string, string> Sources, IReadOnlyList<string> ContrastIssues);

public sealed partial class AqSurveyManagementService
{
    public async Task<Result<AqEventAppearance>> ReadEventAppearanceAsync(Guid eventId, CancellationToken token)
    {
        var scope = await RequireEventAsync(eventId, Manage, token);
        if (!scope.IsSuccess)
            return Failure<AqEventAppearance>(scope.ErrorDetail!);

        var saved = await FindEventAppearanceAsync(eventId, token);
        return TryReadAppearanceOverrides(saved?.TokensJson, out var overrides)
            ? Success(new AqEventAppearance(saved?.Revision ?? 0, overrides))
            : Conflict<AqEventAppearance>("The Event appearance could not be read.");
    }

    public Task<Result<AqEventAppearance>> WriteEventAppearanceAsync(Guid eventId, AqAppearanceOverridesWrite request, CancellationToken token) =>
        store.WriteAsync(async cancellationToken =>
        {
            var scope = await RequireEventAsync(eventId, Manage, cancellationToken);
            if (!scope.IsSuccess)
                return Failure<AqEventAppearance>(scope.ErrorDetail!);

            var owner = scope.Value!;
            var saved = await FindEventAppearanceAsync(eventId, cancellationToken);
            var revision = saved?.Revision ?? 0;
            if (request.ExpectedRevision != revision)
                return Failure<AqEventAppearance>(new("RowVersionConflict", "Reload the current Event appearance before saving."));
            if (request.Overrides is null || !TryReadAppearanceLayer(request.Overrides, out _, out var normalized))
                return Invalid<AqEventAppearance>("Supply supported survey appearance overrides.");

            var json = JsonSerializer.Serialize(normalized);
            if (json == (saved?.TokensJson ?? "{}"))
                return Success(new AqEventAppearance(revision, normalized));

            if (saved is null)
            {
                saved = SurveyEventAppearance.Create(owner.Event);
                store.Add(saved);
            }
            saved.Replace(json);
            await AuditAsync(owner.Actor, "aq.event.appearance.update", eventId, cancellationToken);
            return Success(new AqEventAppearance(saved.Revision, normalized));
        }, token);

    public async Task<Result<AqInheritedTargetAppearance>> ReadInheritedTargetAppearanceAsync(
        Guid targetId, long expectedVersionNo, CancellationToken token)
    {
        var scope = await RequireTargetAsync(targetId, Manage, token);
        if (!scope.IsSuccess)
            return Failure<AqInheritedTargetAppearance>(scope.ErrorDetail!);

        var target = scope.Value.Target;
        var versionError = CheckVersion<AqInheritedTargetAppearance>(target.VersionNo, expectedVersionNo);
        if (versionError is not null)
            return versionError;

        var saved = await FindEventAppearanceAsync(target.EventId, token);
        var workspace = await FindWorkspaceAppearanceAsync(scope.Value.Event.Project.WorkspaceId, token);
        if (!TryReadAppearanceOverrides(saved?.TokensJson, out var overrides) ||
            !TryReadAppearanceLayer(overrides, out var layer, out _) ||
            !TryReadAppearanceOverrides(workspace?.TokensJson, out var workspaceOverrides) ||
            !TryReadAppearanceLayer(workspaceOverrides, out var workspaceLayer, out _))
            return Conflict<AqInheritedTargetAppearance>("The inherited appearance could not be read.");

        var preview = FormDesignSnapshot.Preview(null, workspaceLayer, layer, null);
        return Success(new AqInheritedTargetAppearance(target.VersionNo, saved?.Revision ?? 0, workspace?.Revision ?? 0,
            ToAppearanceTokens(preview.Theme),
            ToAppearanceSources(preview), ToAppearanceContrastIssues(preview)));
    }

    private Task<SurveyEventAppearance?> FindEventAppearanceAsync(Guid eventId, CancellationToken token) =>
        store.FindAsync<SurveyEventAppearance>(settings => settings.EventId == eventId, token);

    private static IReadOnlyDictionary<string, string> ToAppearanceTokens(FormDesignTheme theme) =>
        new Dictionary<string, string>
        {
            ["background"] = theme.Background.ToString(), ["text"] = theme.Text.ToString(),
            ["actionBackground"] = theme.ActionBackground.ToString(), ["actionText"] = theme.ActionText.ToString(),
            ["mode"] = Wire(theme.Mode), ["font"] = Wire(theme.Font),
            ["radius"] = Wire(theme.Radius), ["spacing"] = Wire(theme.Spacing)
        };

    private static IReadOnlyDictionary<string, string> ToAppearanceSources(FormDesignPreview preview) =>
        preview.Sources.Where(item => item.Key is not (FormDesignSetting.Logo or FormDesignSetting.Header))
            .ToDictionary(item => Wire(item.Key), item => Wire(item.Value));

    private static string[] ToAppearanceContrastIssues(FormDesignPreview preview) =>
        preview.ContrastIssues.Select(item => Wire(item.Foreground)).ToArray();

    private static bool TryReadAppearanceOverrides(string? tokensJson, out IReadOnlyDictionary<string, string> overrides)
    {
        overrides = new Dictionary<string, string>();
        try
        {
            if (tokensJson is null)
                return true;

            var stored = JsonSerializer.Deserialize<Dictionary<string, string>>(tokensJson);
            if (stored is null || !TryReadAppearanceLayer(stored, out _, out var normalized))
                return false;

            overrides = normalized;
            return true;
        }
        catch (JsonException)
        {
            return false;
        }
    }

    private static bool TryReadAppearanceLayer(IReadOnlyDictionary<string, string> tokens, out FormDesignLayer layer,
        out SortedDictionary<string, string> normalized)
    {
        layer = new();
        normalized = new(StringComparer.Ordinal);
        if (tokens.Count > 8)
            return false;

        try
        {
            foreach (var (key, value) in tokens)
            {
                if (value is null)
                    return false;

                switch (key)
                {
                    case "background": layer = layer with { Background = FormDesignColor.Parse(value) }; break;
                    case "text": layer = layer with { Text = FormDesignColor.Parse(value) }; break;
                    case "actionBackground": layer = layer with { ActionBackground = FormDesignColor.Parse(value) }; break;
                    case "actionText": layer = layer with { ActionText = FormDesignColor.Parse(value) }; break;
                    case "mode" when TryWireEnum(value, out FormDesignMode mode): layer = layer with { Mode = mode }; break;
                    case "font" when TryWireEnum(value, out FormDesignFont font): layer = layer with { Font = font }; break;
                    case "radius" when TryWireEnum(value, out FormDesignRadius radius): layer = layer with { Radius = radius }; break;
                    case "spacing" when TryWireEnum(value, out FormDesignSpacing spacing): layer = layer with { Spacing = spacing }; break;
                    default: return false;
                }
                normalized.Add(key, value.StartsWith('#') ? value.ToUpperInvariant() : value);
            }
            return true;
        }
        catch (ArgumentException)
        {
            return false;
        }
    }
}
