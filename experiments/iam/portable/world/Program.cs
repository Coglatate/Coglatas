using Portable;

// Inspect emitted references, including dependencies injected by build imports.
static bool PortableReference(string? name) =>
    name == "System" || name?.StartsWith("System.", StringComparison.Ordinal) == true;

var core = typeof(Decision).Assembly;
if (core.GetReferencedAssemblies().Any(a => !PortableReference(a.Name)) ||
    typeof(Room).Assembly.GetReferencedAssemblies().Any(a => a.Name != core.GetName().Name && !PortableReference(a.Name)))
    throw new InvalidOperationException("Unexpected dependency in portable consumer");
foreach (var forbidden in new[] { "Coglatas.Domain", "Microsoft.EntityFrameworkCore", "Systematic" })
    if (PortableReference(forbidden)) throw new InvalidOperationException("Dependency control was missed");

var room = new Room("realm-a", "studio", "owner", ["guest"]);
var policy = new Entry("realm-a", "guest");
foreach (var (target, expected) in new[]
{
    (room, true),
    (room with { Realm = "realm-b" }, false),
    (room with { Visitors = [] }, false),
    (room with { Owner = "guest", Visitors = [] }, true)
})
{
    var result = await policy.CheckAsync(target);
    if ((result is Decision.Allowed) != expected ||
        (!expected && result is not Decision.Denied { Failure: Denial.Hidden }) ||
        result.Evidence is not { PolicyRevision: "entry-v1", AuthorityRevision: null })
        throw new InvalidOperationException();
}
Console.WriteLine("World entry: 4 cases passed");

sealed record Room(string Realm, string Name, string Owner, string[] Visitors);

sealed class Entry(string realm, string avatar) : IPolicy<Room>
{
    public Task<Decision> EvaluateAsync(Room room, CancellationToken cancellation)
    {
        var evidence = new Evidence(Completeness.Partial, PolicyRevision: "entry-v1");
        return Task.FromResult<Decision>(
            room.Realm == realm && (room.Owner == avatar || room.Visitors.Contains(avatar))
                ? new Decision.Allowed(evidence)
                : new Decision.Denied(Denial.Hidden, evidence));
    }
}
