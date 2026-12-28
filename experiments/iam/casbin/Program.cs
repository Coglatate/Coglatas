using Casbin;
using System.Text.Json;
using System.Diagnostics;

var rows = new List<object>();
var times = new List<double>();
var engine = new Enforcer("model.conf", "policy.csv");
foreach (var row in JsonDocument.Parse(File.ReadAllText(args[0])).RootElement.EnumerateArray())
{
    var input = row.GetProperty("inputs");
    string Read(string field) => input.GetProperty(field).GetString() ?? "";
    bool Active(string field) => Read(field) is "active" or "starts-now";
    bool Flag(string field) => input.GetProperty(field).GetBoolean();
    var actor = Guid.NewGuid().ToString("N");
    const string scope = "T/A";
    if (Read("workspaceRole") is "owner" or "admin") engine.AddGroupingPolicy(actor, "manager", scope);
    if (Active("createTenant") || Active("createWorkspace")) engine.AddGroupingPolicy(actor, "delegated", scope);
    if (Read("group") != "" && Read("group") == Read("managedGroup")) engine.AddGroupingPolicy(actor, "groupManager", scope);
    var eligible = Flag("tenantActive") && Flag("tenantMember") && Flag("userActive") &&
        Read("workspaceState") == "active" && Read("workspaceRole") != "";
    var visible = Read("visibility") == "MembersOnly" || Active("visibilityGrant");
    var domain = Read("tenant") == Read("workspaceTenant") ? scope : "foreign/A";
    bool Check() => engine.Enforce(actor, domain, "create", eligible ? "yes" : "no", visible ? "yes" : "no");
    var allowed = Check();
    for (var i = 0; i < 50; i++)
    {
        var start = Stopwatch.GetTimestamp();
        if (Check() != allowed) throw new InvalidOperationException();
        times.Add(Stopwatch.GetElapsedTime(start).TotalMilliseconds);
    }
    rows.Add(new { id = row.GetProperty("id").GetString(), outcome = allowed ? "allow" : "deny" });
}
bool Grant() => engine.Enforce("probe", "T/A", "create", "yes", "yes");
engine.AddGroupingPolicy("probe", "delegated", "T/A");
if (!Grant() || engine.Enforce("probe", "T/B", "create", "yes", "yes")) throw new InvalidOperationException();
engine.RemoveGroupingPolicy("probe", "delegated", "T/A");
if (Grant()) throw new InvalidOperationException();
engine.LoadPolicy();
if (Grant()) throw new InvalidOperationException();
times.Sort();
Console.WriteLine(JsonSerializer.Serialize(new { samples = times.Count,
    ms = new[] { .5, .95, .99 }.Select(p => times[(int)(times.Count*p)]), opsSecond = times.Count*1000/times.Sum() }));
File.WriteAllText(args[1], JsonSerializer.Serialize(rows));

// Publish independent immutable snapshots. A reader holding the old
// snapshot can still decide under it, even after a replacement is visible.
var old = new Enforcer("model.conf", "policy.csv");
old.AddGroupingPolicy("reader", "delegated", "T/A");
var current = old;
var loaded = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
var released = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
var pending = Task.Run(async () =>
{
    var snapshot = Volatile.Read(ref current);
    loaded.SetResult();
    await released.Task;
    return snapshot.Enforce("reader", "T/A", "create", "yes", "yes");
});
await loaded.Task;
Interlocked.Exchange(ref current, new Enforcer("model.conf", "policy.csv"));
released.SetResult();
if (!await pending || current.Enforce("reader", "T/A", "create", "yes", "yes"))
    throw new InvalidOperationException("Snapshot isolation failed");
