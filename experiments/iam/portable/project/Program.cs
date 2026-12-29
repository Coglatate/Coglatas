using Coglatas.Application.Common;
using Coglatas.Application.Projects;
using Coglatas.Domain.Enums;
using Portable;
using Options = Coglatas.Application.Common.Result<Coglatas.Application.Projects.ProjectCreateOptionsResponse>;

var workspace = new Guid(1, 0, 0, new byte[8]);
var group = new Guid(2, 0, 0, new byte[8]);
var request = new Create(workspace, null, ProjectVisibility.MembersOnly);
var source = new Source();
var policy = new ProjectOptions(source);
var count = 0;

async Task Expect(Create operation, Decision expected)
{
    if (await policy.CheckAsync(operation) != expected)
        throw new InvalidOperationException($"Mismatch on row {count}");
    count++;
}

foreach (var invalid in new[] { request with { Group = Guid.Empty }, request with { Visibility = (ProjectVisibility)999 } })
{
    try
    {
        await policy.CheckAsync(invalid);
        throw new InvalidOperationException();
    }
    catch (ArgumentException e) when (e.ParamName == "request") { count++; }
}

var allowed = new Decision.Allowed(new());
var denied = new Decision.Denied(Denial.Forbidden, new());
var unavailable = new Decision.Indeterminate(Interruption.EvaluationUnavailable);
var dependency = new Decision.Indeterminate(Interruption.Dependency);
var options = new ProjectCreateOptionsResponse(workspace, true, [ProjectVisibility.MembersOnly], []);
source.Return(Options.Success(options));
await Expect(request, allowed);
await Expect(request with { Visibility = ProjectVisibility.Restricted }, denied);
await Expect(request with { Workspace = group }, unavailable);

// Next options snapshot has only group authority after the supplemental grant ends.
source.Return(Options.Success(options with { CanCreateUngrouped = false, Groups = [new(group, "private")] }));
await Expect(request, denied);
await Expect(request with { Group = group }, allowed);
await Expect(request with { Group = workspace }, denied);
source.Return(Options.Success(new(workspace, false, [], [])));
await Expect(request with { Group = group }, denied);

foreach (var (code, expected) in new Dictionary<string, Decision>
{
    ["NotFound"] = new Decision.Denied(Denial.Hidden, new()),
    ["TenantMembershipRequired"] = new Decision.Denied(Denial.MembershipUnavailable, new()),
    ["CapabilityDenied"] = denied,
    ["DependencyUnavailable"] = dependency,
    ["FutureCode"] = unavailable
})
{
    source.Return(Options.Failure(new ApplicationErrorDetail(code, "private")));
    await Expect(request, expected);
}

foreach (var reason in Enum.GetValues<Precondition>())
{
    source.Return(Options.Failure(new ApplicationErrorDetail(reason.ToString(), "private")));
    try
    {
        await policy.CheckAsync(request);
        throw new InvalidOperationException();
    }
    catch (Blocked error) when (error.Reason == reason) { count++; }
}

source.Read = _ => throw new TimeoutException();
await Expect(request, dependency);
using var cancel = new CancellationTokenSource();
source.Read = token =>
{
    if (token != cancel.Token) throw new InvalidOperationException();
    cancel.Cancel();
    return Task.FromResult(Options.Success(options));
};
try
{
    await policy.CheckAsync(request, cancel.Token);
    throw new InvalidOperationException();
}
catch (OperationCanceledException e) when (e.CancellationToken == cancel.Token) { count++; }
Console.WriteLine($"Project options: {count} cases passed");

sealed class Source : ICanonicalProjectCreateService
{
    public Func<CancellationToken, Task<Options>> Read { get; set; } = _ => throw new InvalidOperationException();

    public void Return(Options options) => Read = _ => Task.FromResult(options);

    public Task<Options> GetCreateOptionsAsync(Guid workspaceId, CancellationToken cancellationToken) =>
        Read(cancellationToken);

    public Task<Result<CanonicalProjectCreateResponse>> CreateAsync(Guid workspaceId,
        CanonicalCreateProjectRequest request, string? clientRequestIdentity, CancellationToken cancellationToken) =>
        throw new InvalidOperationException("The preview must never issue a command.");
}
