using System.Security.Claims;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Net.Http.Headers;

const string scheme = "SyntheticLocal";
const string issuer = "https://provider.invalid";
var identity = new External(issuer, "123", "same@example.invalid");
var links = new[] { new Link(issuer, "123", "local-a") };
var directory = new DirectoryState("tenant-a", issuer, links);
var services = new ServiceCollection();
services.AddLogging();
services.AddDataProtection().UseEphemeralDataProtectionProvider();
services.AddAuthentication(scheme).AddCookie(scheme, options =>
{
    options.SlidingExpiration = false;
    options.Cookie.SecurePolicy = CookieSecurePolicy.Always;
    options.Events.OnValidatePrincipal = context =>
    {
        var account = context.Principal?.FindFirstValue(ClaimTypes.NameIdentifier);
        var session = context.Principal?.FindFirstValue("session_id");
        if (account != "local-a" || session != "session-a" || !directory.Active)
            context.RejectPrincipal();
        return Task.CompletedTask;
    };
});
await using var provider = services.BuildServiceProvider(validateScopes: true);

DefaultHttpContext Request(IServiceProvider scope)
{
    var context = new DefaultHttpContext { RequestServices = scope };
    context.Request.Scheme = "https";
    context.Request.Host = new HostString("pilot.invalid");
    return context;
}

var checks = 0;
void Check(bool condition)
{
    if (!condition) throw new InvalidOperationException($"Check {checks + 1} failed");
    checks++;
}

Check(directory.Resolve("tenant-b", identity) is null);
Check(directory.Resolve("tenant-a", identity with { Issuer = "https://other.invalid" }) is null);
Check(directory.Resolve("tenant-a", identity with { Subject = "456" }) is null);
Check(directory.Resolve("tenant-a", identity with { Email = "changed@example.invalid" }) == "local-a");
directory.Links = [.. links, new Link(issuer, "123", "local-b")];
Check(directory.Resolve("tenant-a", identity) is null);
directory.Links = links;
directory.Member = false;
Check(directory.Resolve("tenant-a", identity) is null);
directory.Member = true;

string cookie;
await using (var scope = provider.CreateAsyncScope())
{
    var request = Request(scope.ServiceProvider);
    var account = directory.Resolve("tenant-a", identity) ?? throw new InvalidOperationException();
    await request.SignInAsync(scheme, new ClaimsPrincipal(new ClaimsIdentity(
        [new Claim(ClaimTypes.NameIdentifier, account), new Claim("session_id", "session-a")], scheme)));
    var header = SetCookieHeaderValue.Parse(request.Response.Headers.SetCookie.Single());
    Check(header.HttpOnly && header.Secure);
    cookie = $"{header.Name}={header.Value}";
}

async Task<bool> AuthenticatedAsync()
{
    await using var scope = provider.CreateAsyncScope();
    var request = Request(scope.ServiceProvider);
    request.Request.Headers.Cookie = cookie;
    var result = await request.AuthenticateAsync(scheme);
    return result.Succeeded;
}

Check(await AuthenticatedAsync());
directory.Member = false;
Check(!await AuthenticatedAsync());
directory.Member = true;
directory.AccountEnabled = false;
Check(!await AuthenticatedAsync());
directory.AccountEnabled = true;
directory.Revoked = true;
Check(!await AuthenticatedAsync());
Console.WriteLine($"Synthetic identity and cookie checks passed: {checks}");

sealed record External(string Issuer, string Subject, string Email);
sealed record Link(string Issuer, string Subject, string Account);

// Input begins after remote authentication. Only synthetic data exists here.
sealed class DirectoryState(string tenant, string trustedIssuer, Link[] links)
{
    public Link[] Links { get; set; } = links;
    public bool AccountEnabled { get; set; } = true;
    public bool Member { get; set; } = true;
    public bool Revoked { get; set; }
    public bool Active => AccountEnabled && Member && !Revoked;

    public string? Resolve(string currentTenant, External external)
    {
        if (currentTenant != tenant || external.Issuer != trustedIssuer || !Member || !AccountEnabled)
            return null;
        var matches = Links.Where(link => link.Issuer == external.Issuer &&
            link.Subject == external.Subject).Take(2).ToArray();
        return matches.Length == 1 && matches[0].Account == "local-a" ? matches[0].Account : null;
    }
}
