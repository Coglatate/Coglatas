using System.Text.RegularExpressions;
using Microsoft.OpenApi;

namespace Coglatas.Web.OpenApi;

internal static partial class OperationIds
{
    public static void Assign(OpenApiDocument document)
    {
        var assigned = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var (path, item) in document.Paths!)
        {
            if (item.Operations is null) continue;
            foreach (var (method, operation) in item.Operations)
            {
                if (string.IsNullOrWhiteSpace(operation.OperationId))
                    operation.OperationId = DefaultId(path, method.Method);
                if (!assigned.Add(operation.OperationId))
                    throw new InvalidOperationException($"Duplicate operation ID {operation.OperationId} at {method} {path}");
            }
        }
    }

    internal static string DefaultId(string path, string method)
    {
        var segments = path.Split('/', StringSplitOptions.RemoveEmptyEntries).ToList();
        if (segments.FirstOrDefault() == "api") segments.RemoveAt(0);
        var version = "v1";
        if (segments.Count > 0 && VersionSegment().IsMatch(segments[0]))
        {
            version = segments[0];
            segments.RemoveAt(0);
        }
        var resource = string.Concat(segments.Select(segment => segment.StartsWith('{') ? "ById" : Pascal(segment)));
        return Pascal(version) + resource + Pascal(method.ToLowerInvariant());
    }

    private static string Pascal(string value) => string.Concat(Words().Matches(value)
        .Select(match => char.ToUpperInvariant(match.Value[0]) + match.Value[1..]));

    [GeneratedRegex("^[vV][0-9]+$")]
    private static partial Regex VersionSegment();

    [GeneratedRegex("[a-zA-Z0-9]+")]
    private static partial Regex Words();
}
