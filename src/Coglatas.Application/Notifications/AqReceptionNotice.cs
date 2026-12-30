using System.Globalization;

namespace Coglatas.Application.Notifications;

public static class AqReceptionNotice
{
    public const string RelatedEntityType = "AqReceptionStop";
    public const string Title = "Survey reception stopped";
    private const string Prefix = "aq-reception-stop";

    public static string LogicalKey(Guid targetId, long targetVersion, Guid preferenceId, long preferenceVersion) =>
        string.Create(CultureInfo.InvariantCulture, $"{Prefix}/{targetId:N}/{targetVersion}/{preferenceId:N}/{preferenceVersion}");

    public static bool TryReadLogicalKey(string? key, Guid targetId, out long targetRevision, out Guid preferenceId, out long preferenceVersion)
    {
        targetRevision = 0;
        preferenceId = Guid.Empty;
        preferenceVersion = 0;
        return key?.Split('/') is [Prefix, var target, var targetVersion, var preference, var version] &&
            targetId != Guid.Empty && Guid.TryParseExact(target, "N", out var parsedTarget) && parsedTarget == targetId &&
            long.TryParse(targetVersion, NumberStyles.None, CultureInfo.InvariantCulture, out targetRevision) && targetRevision > 0 &&
            Guid.TryParseExact(preference, "N", out preferenceId) && preferenceId != Guid.Empty &&
            long.TryParse(version, NumberStyles.None, CultureInfo.InvariantCulture, out preferenceVersion) && preferenceVersion > 0;
    }
}
