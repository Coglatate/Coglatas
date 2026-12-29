using System.Text.Json;
using StronglyTypedIds;
using Vogen;

using var bindings = JsonDocument.Parse(Console.In.ReadToEnd());
var keys = bindings.RootElement.GetProperty("synthetic").EnumerateArray()
    .Select(row => row.GetProperty("key").GetString()!).ToArray();
if (keys.Length == 0 || !keys.Contains("project.create") || !keys.Contains("Project.Create"))
    throw new InvalidDataException("Missing case controls");

foreach (var key in keys)
    if (new Native(key).Value != key || Generated.From(key).Value != key || new GeneratedId(key).Value != key)
        throw new InvalidDataException("Unexpected normalization");

foreach (var left in keys)
foreach (var right in keys)
{
    var equal = StringComparer.Ordinal.Equals(left, right);
    if (new Native(left).Equals(new Native(right)) != equal ||
        Generated.From(left).Equals(Generated.From(right)) != equal ||
        new GeneratedId(left).Equals(new GeneratedId(right)) != equal)
        throw new InvalidDataException("Identifier equality drift");
}
Console.WriteLine($"{keys.Length} strings, {keys.Length * keys.Length} pairs per implementation");

readonly record struct Native(string Value);

[ValueObject<string>]
readonly partial struct Generated;

[StronglyTypedId(Template.String)]
readonly partial struct GeneratedId;
