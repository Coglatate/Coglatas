// Isolated verification branch only. Never merge this synthetic host into a product branch.
using System.Diagnostics;
using System.Security.Claims;
using System.Security.Cryptography;
using System.Text.Json;
using Coglatas.Application;
using Coglatas.Application.Auth;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.ProjectIde.Runtime;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Domain.ProjectIde;
using Coglatas.Infrastructure;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Tests.PostgreSql;
using Coglatas.Web;
using Coglatas.Web.Configuration;
using Coglatas.Web.Controllers;
using Coglatas.Web.Extensions;
using Coglatas.Web.Middleware;
using Coglatas.Web.ProjectIde;
using Coglatas.Web.Realtime;
using Coglatas.Web.Security;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace Coglatas.Tests.Web;

public sealed partial class DevelopmentRuntimeHttpPostgreSqlTests
{
    [PostgreSqlFact]
    [Trait("Category", "PostgreSQLIntegration")]
    public Task Runtime_browser_qualifies_both_chromium_projects() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                var repository = RequiredEnvironment("COGLATAS_RUNTIME_BROWSER_ROOT");
                var evidencePath = RequiredEnvironment("COGLATAS_RUNTIME_BROWSER_RECEIPT");
                var webRoot = Path.Combine(repository, "src", "Coglatas.Web", "wwwroot");
                Assert.True(AngularSpaFallback.HasAngularBuild(webRoot));
                var temporaryRoot = Path.Combine(Path.GetTempPath(), "coglatas-runtime-browser-" + Guid.NewGuid().ToString("N"));
                Directory.CreateDirectory(temporaryRoot);
                try
                {
                    var email = $"runtime-browser-{Guid.NewGuid():N}@example.test";
                    var password = Convert.ToHexString(RandomNumberGenerator.GetBytes(24)) + "aA1!";
                    var tenant = new Tenant { Id = Guid.NewGuid(), Name = "Runtime Browser", DisplayName = "Runtime Browser", Slug = PrimaryTenantSlug };
                    var runId = Guid.NewGuid();
                    // Allocate the fixture project via the existing browser seed before composing the Source authority.
                    User user;
                    Project project;
                    Session producerSession;
                    await using (var seedHost = CreateBrowserHost(database, webRoot, temporaryRoot, new RecordingAuthority(Guid.Empty, Guid.Empty, Guid.Empty, Guid.Empty)))
                    await using (var scope = seedHost.Services.CreateAsyncScope())
                    {
                        var writer = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                        await using (writer)
                        {
                            Assert.True(await PostgreSqlMigrationTestDatabase.ScalarAsync<bool>(database,
                                "SELECT to_regnamespace('projectide_development') IS NULL"));
                            await CompilerRecordingDevelopmentSchema.ProvisionAsync(writer);
                            writer.Tenants.Add(tenant);
                            await writer.SaveChangesAsync();
                            await AppDbContextSeed.SeedPlansAsync(writer);
                            await AppDbContextSeed.SeedBrowserSmokeAsync(writer, scope.ServiceProvider.GetRequiredService<IPasswordHasher>(),
                                scope.ServiceProvider.GetRequiredService<IFileStorageService>(), tenant.Id, email, password);
                            user = await writer.Users.SingleAsync(item => item.NormalizedEmail == email.ToUpperInvariant());
                            project = await writer.Projects.SingleAsync(item => item.TenantId == tenant.Id && item.Slug == "browser-smoke-project");
                            // The broad smoke seed grants this actor two active Workspaces.
                            // The unchanged Runtime journey has no Workspace selection step.
                            // Hold the primary project, actor and membership constant; archive only
                            // the unrelated synthetic secondary Workspace in this disposable DB.
                            var activeWorkspaces = writer.Workspaces.Where(workspace =>
                                workspace.TenantId == tenant.Id && workspace.DeletedAt == null &&
                                workspace.Status == WorkspaceStatus.Active &&
                                writer.WorkspaceMembers.Any(member => member.WorkspaceId == workspace.Id &&
                                    member.UserId == user.Id && member.Status == MembershipStatus.Active));
                            var before = await activeWorkspaces.Select(workspace => workspace.Id).ToArrayAsync();
                            Assert.Equal(SystemRole.User, user.SystemRole);
                            Assert.Contains(project.WorkspaceId, before);
                            Assert.Equal(2, before.Length);
                            var secondary = await writer.Workspaces.SingleAsync(workspace =>
                                workspace.TenantId == tenant.Id && workspace.Slug == "browser-smoke-workspace-secondary");
                            Assert.NotEqual(project.WorkspaceId, secondary.Id);
                            Assert.Contains(secondary.Id, before);
                            secondary.Status = WorkspaceStatus.Archived;
                            await writer.SaveChangesAsync();
                            Assert.Equal(project.WorkspaceId, Assert.Single(await activeWorkspaces.Select(workspace => workspace.Id).ToArrayAsync()));
                            producerSession = new Session { UserId = user.Id, SessionKeyHash = Guid.NewGuid().ToString("N"),
                                ExpiresAt = DateTimeOffset.UtcNow.AddHours(1), LastSeenAt = DateTimeOffset.UtcNow };
                            writer.Sessions.Add(producerSession);
                            await writer.SaveChangesAsync();
                        }
                    }

                    var authority = new RecordingAuthority(tenant.Id, user.Id, project.Id, runId);
                    await using var app = CreateBrowserHost(database, webRoot, temporaryRoot, authority);
                    // Reuse the existing test-owned server recording producer, never synthesize an HTTP receipt.
                    var principal = new ClaimsPrincipal(new ClaimsIdentity(
                        [new Claim(ClaimTypes.NameIdentifier, user.Id.ToString()), new Claim("session_id", producerSession.Id.ToString())], Scheme));
                    var receipt = await RecordAsync(app.Services, principal, tenant.Id, project.Id, runId);
                    authority.Source = new(receipt.Source, ContentDigest.Parse(SourceJson.FromObject(new
                    {
                        algorithm = ContentDigest.Algorithm, value = receipt.SourceDigest
                    })));

                    await app.StartAsync();
                    var address = new Uri(app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single());
                    Assert.Equal("127.0.0.1", address.Host);
                    Assert.NotEqual(4173, address.Port);
                    var reportPath = Path.Combine(temporaryRoot, "browser-report.json");
                    var outcome = await RunBrowserAsync(repository, address, email, password, project.Id, runId, receipt.ReceiptDigest, reportPath);
                    await app.StopAsync();

                    var cases = ReadBrowserCases(reportPath);
                    var browserPassed = outcome == 0 && cases.Count == 2 &&
                        cases.All(item => item.Status == "passed" && item.Retry == 0) &&
                        cases.Select(item => item.Project).Order(StringComparer.Ordinal)
                            .SequenceEqual(new[] { "chromium-desktop", "chromium-mobile" });
                    var observed = new
                    {
                        schemaVersion = 1,
                        sourceHead = RequiredEnvironment("COGLATAS_RUNTIME_BROWSER_SOURCE"),
                        sourceTree = RequiredEnvironment("COGLATAS_RUNTIME_BROWSER_TREE"),
                        fixtureHead = RequiredEnvironment("COGLATAS_RUNTIME_BROWSER_FIXTURE"),
                        servedIndexSha256 = Convert.ToHexStringLower(SHA256.HashData(await File.ReadAllBytesAsync(Path.Combine(webRoot, "index.html")))),
                        host = "KESTREL_DEVELOPMENT_EXPLICIT_SYNTHETIC_COMPOSITION",
                        actualEntryPointExecuted = false,
                        originalSpec = "tests/ui/projectide-runtime-recordings.browser.ts",
                        realCookieLogin = browserPassed,
                        database = "DISPOSABLE_POSTGRESQL",
                        fixtureWorkspaceSelection = "SINGLE_ACTIVE_AUTHORIZED_WORKSPACE",
                        fixtureActiveWorkspaceCountBefore = 2,
                        fixtureActiveWorkspaceCountAfter = 1,
                        operationalProviderActivation = false,
                        exitCode = outcome,
                        cases
                    };
                    // Never publish Playwright's raw JSON, request headers, fixture IDs or credentials.
                    Directory.CreateDirectory(Path.GetDirectoryName(evidencePath)!);
                    await File.WriteAllTextAsync(evidencePath, JsonSerializer.Serialize(observed));
                    Assert.Equal(0, outcome);
                    Assert.Equal(new[] { "chromium-desktop", "chromium-mobile" }, cases.Select(item => item.Project).Order(StringComparer.Ordinal));
                    Assert.All(cases, item =>
                    {
                        Assert.Equal("looks up a server-issued Compiler recording through the development Runtime", item.Title);
                        Assert.Equal("passed", item.Status);
                        Assert.Equal(0, item.Retry);
                    });
                }
                finally
                {
                    if (Directory.Exists(temporaryRoot))
                        Directory.Delete(temporaryRoot, recursive: true);
                }
            });

    private static WebApplication CreateBrowserHost(string database, string webRoot, string temporaryRoot, RecordingAuthority authority)
    {
        var builder = WebApplication.CreateBuilder(new WebApplicationOptions
        {
            EnvironmentName = Environments.Development, ApplicationName = typeof(AuthController).Assembly.GetName().Name,
            WebRootPath = webRoot
        });
        builder.WebHost.UseKestrel().UseUrls("http://127.0.0.1:0");
        builder.Logging.ClearProviders();
        builder.Configuration.AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["ConnectionStrings:DefaultConnection"] = database,
            ["Tenancy:AppMode"] = "SaaS",
            ["Tenancy:TenantResolutionStrategy"] = "Host",
            ["Tenancy:DefaultTenantSlug"] = PrimaryTenantSlug,
            ["Tenancy:SeedOnStartup"] = "false",
            ["Security:CookieSecurePolicy"] = "SameAsRequest",
            ["Security:RequireHttps"] = "false",
            ["Security:EnableHsts"] = "false",
            ["Security:EnableCsrfProtection"] = "true",
            ["Security:EnableRateLimiting"] = "false",
            ["FileStorage:Provider"] = "LocalFileSystem",
            ["FileStorage:RootPath"] = Path.Combine(temporaryRoot, "files"),
            ["FileStorage:AllowedExtensions:0"] = ".txt",
            ["FileStorage:AllowedContentTypes:0"] = "text/plain",
            [ProjectIdeDevelopmentRuntime.EnabledConfigurationKey] = "true"
        });
        var keyPath = Directory.CreateDirectory(Path.Combine(temporaryRoot, "keys"));
        builder.Services.AddDataProtection().PersistKeysToFileSystem(keyPath);
        builder.Services.AddApplication().AddInfrastructure(builder.Configuration).AddWebServices(builder.Configuration);
        builder.Services.AddControllers().AddApplicationPart(typeof(AuthController).Assembly);
        builder.Services.AddAuthentication(Scheme).AddCookie(options =>
        {
            HttpSecurityPolicy.ConfigureAuthenticationCookie(options, new SecurityOptions { RequireHttps = false });
            options.Cookie.SecurePolicy = CookieSecurePolicy.SameAsRequest;
            options.EventsType = typeof(DbSessionCookieAuthenticationEvents);
        });
        builder.Services.AddAuthorization();
        builder.Services.AddSignalR();
        builder.Services.AddSingleton<IProjectIdeRecordingSourceResolver>(authority);
        builder.Services.AddSingleton<IProjectIdeOperationAuthorization>(authority);
        var registered = builder.AddProjectIdeDevelopmentRuntime();
        Assert.True(registered);
        var app = builder.Build();
        app.UseMiddleware<GlobalExceptionHandlingMiddleware>();
        app.UseMiddleware<SecurityHeadersMiddleware>();
        app.UseStaticFiles(new StaticFileOptions
        {
            RequestPath = AngularSpaFallback.AppRequestPath,
            OnPrepareResponse = context => AngularSpaFallback.ApplyStaticFileHeaders(context.Context.Response, context.Context.Request.Path)
        });
        app.UseRouting();
        app.UseCors(HttpSecurityPolicy.CorsPolicyName);
        app.UseMiddleware<TenantResolutionMiddleware>();
        app.UseWebSockets();
        app.UseMiddleware<RealtimeOriginMiddleware>();
        app.UseAuthentication();
        app.Services.GetRequiredService<CsrfProtectionState>().MarkMiddlewareActive();
        app.UseMiddleware<CsrfProtectionMiddleware>();
        app.UseAuthorization();
        app.UseMiddleware<FileUploadFormBoundaryMiddleware>();
        app.MapControllers();
        Assert.True(app.MapProjectIdeDevelopmentRuntime(registered));
        app.MapGet("/api/ui/runtime-config.js", async (IFeatureFlagService flags, CancellationToken token) =>
        {
            var values = new Dictionary<string, bool>(StringComparer.Ordinal)
            {
                ["realtime.signalR"] = await flags.IsEnabledAsync(FeatureKeys.RealtimeSignalR, token),
                ["tasks.kanbanV1"] = await flags.IsEnabledAsync(FeatureKeys.KanbanV1, token),
                ["tasks.ganttV1"] = await flags.IsEnabledAsync(FeatureKeys.GanttV1, token),
                ["projectide.developmentRuntime"] = true
            };
            return Results.Text($"window.__COGLATAS_FEATURE_FLAGS__ = {JsonSerializer.Serialize(values)};", "text/javascript; charset=utf-8");
        });
        app.MapHub<AppHub>("/hubs/app");
        AngularSpaFallback.MapEndpointFallback(app, webRoot);
        return app;
    }

    private static string RequiredEnvironment(string key) => Environment.GetEnvironmentVariable(key) is { Length: > 0 } value
        ? value : throw new InvalidOperationException("Explicit isolated browser verification environment is required.");

    private static async Task<int> RunBrowserAsync(string repository, Uri address, string email, string password,
        Guid projectId, Guid runId, string receiptDigest, string reportPath)
    {
        var info = new ProcessStartInfo("node") { WorkingDirectory = repository, UseShellExecute = false,
            RedirectStandardOutput = true, RedirectStandardError = true, CreateNoWindow = true };
        foreach (var arg in new[] { "node_modules/@playwright/test/cli.js", "test",
                     "--config=playwright.projectide-runtime-real.config.ts", "--project=chromium-desktop",
                     "--project=chromium-mobile", "--workers=1", "--reporter=json", "--global-timeout=300000" })
            info.ArgumentList.Add(arg);
        info.Environment.Clear();
        foreach (var key in new[] { "PATH", "HOME", "XDG_CACHE_HOME", "TMPDIR", "TEMP", "TMP", "SystemRoot", "WINDIR", "PLAYWRIGHT_BROWSERS_PATH" })
            if (Environment.GetEnvironmentVariable(key) is { } value)
                info.Environment[key] = value;
        info.Environment["CI"] = "true";
        info.Environment["FORCE_COLOR"] = "0";
        info.Environment["PLAYWRIGHT_BASE_URL"] = address.GetLeftPart(UriPartial.Authority);
        info.Environment["PLAYWRIGHT_JSON_OUTPUT_FILE"] = reportPath;
        info.Environment["COGLATAS_BROWSER_SMOKE_EMAIL"] = email;
        info.Environment["COGLATAS_BROWSER_SMOKE_PASSWORD"] = password;
        info.Environment["COGLATAS_PROJECTIDE_RUNTIME_PROJECT_ID"] = projectId.ToString();
        info.Environment["COGLATAS_PROJECTIDE_RUNTIME_RUN_ID"] = runId.ToString();
        info.Environment["COGLATAS_PROJECTIDE_RUNTIME_RECEIPT_DIGEST"] = receiptDigest;
        using var process = Process.Start(info) ?? throw new InvalidOperationException("The isolated browser process could not start.");
        var output = process.StandardOutput.ReadToEndAsync();
        var errors = process.StandardError.ReadToEndAsync();
        using var deadline = new CancellationTokenSource(TimeSpan.FromMinutes(6));
        try { await process.WaitForExitAsync(deadline.Token); }
        catch (OperationCanceledException)
        {
            if (!process.HasExited) process.Kill(entireProcessTree: true);
            await process.WaitForExitAsync();
            throw new InvalidOperationException("The bounded browser verification process expired.");
        }
        finally { await Task.WhenAll(output, errors); }
        return process.ExitCode;
    }

    private sealed record BrowserCase(string Project, string Title, string Status, int Retry, IReadOnlyList<int> FailureLines);

    // Extract only numeric locations in the unchanged public spec, never error messages,
    // stack traces, URLs, selectors, request bodies or fixture identifiers.
    private static IReadOnlyList<int> ReadFailureLines(JsonElement result)
    {
        const string marker = "projectide-runtime-recordings.browser.ts:";
        var lines = new SortedSet<int>();
        void VisitError(JsonElement error)
        {
            if (error.ValueKind != JsonValueKind.Object)
                return;
            if (error.TryGetProperty("location", out var location) && location.ValueKind == JsonValueKind.Object &&
                location.TryGetProperty("file", out var file) && file.ValueKind == JsonValueKind.String &&
                file.GetString()!.EndsWith("projectide-runtime-recordings.browser.ts", StringComparison.Ordinal) &&
                location.TryGetProperty("line", out var number) && number.ValueKind == JsonValueKind.Number &&
                number.TryGetInt32(out var locationLine) && locationLine is > 0 and <= 100)
                lines.Add(locationLine);
            if (!error.TryGetProperty("stack", out var value) || value.ValueKind != JsonValueKind.String)
                return;
            var stack = value.GetString()!;
            var offset = 0;
            while ((offset = stack.IndexOf(marker, offset, StringComparison.Ordinal)) >= 0)
            {
                offset += marker.Length;
                var end = offset;
                while (end < stack.Length && char.IsAsciiDigit(stack[end]))
                    end++;
                if (end < stack.Length && stack[end] == ':' &&
                    int.TryParse(stack.AsSpan(offset, end - offset), out var line) && line is > 0 and <= 100)
                    lines.Add(line);
            }
        }
        if (result.TryGetProperty("error", out var primary))
            VisitError(primary);
        if (result.TryGetProperty("errors", out var errors) && errors.ValueKind == JsonValueKind.Array)
            foreach (var error in errors.EnumerateArray())
                VisitError(error);
        return lines.ToArray();
    }

    private static IReadOnlyList<BrowserCase> ReadBrowserCases(string reportPath)
    {
        using var report = JsonDocument.Parse(File.ReadAllBytes(reportPath));
        var cases = new List<BrowserCase>();
        void Visit(JsonElement suite)
        {
            if (suite.TryGetProperty("specs", out var specs))
                foreach (var spec in specs.EnumerateArray())
                    foreach (var test in spec.GetProperty("tests").EnumerateArray())
                        foreach (var result in test.GetProperty("results").EnumerateArray())
                            cases.Add(new BrowserCase(test.GetProperty("projectName").GetString()!, spec.GetProperty("title").GetString()!,
                                result.GetProperty("status").GetString()!, result.GetProperty("retry").GetInt32(), ReadFailureLines(result)));
            if (suite.TryGetProperty("suites", out var suites))
                foreach (var nested in suites.EnumerateArray()) Visit(nested);
        }
        foreach (var suite in report.RootElement.GetProperty("suites").EnumerateArray()) Visit(suite);
        return cases;
    }
}
