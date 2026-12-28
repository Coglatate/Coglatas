using System.Diagnostics;
using System.Security.Claims;
using System.Text.Json;
using Coglatas.Application.Projects;
using Coglatas.Application.Tenancy;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Microsoft.AspNetCore.Authorization;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Coglatas.Tests.PostgreSql;

public sealed partial class Wpc02CCanonicalProjectCreatePostgreSqlTests
{
    private sealed record CreateRequirement : IAuthorizationRequirement;
    private sealed record Attempt(ICanonicalProjectCreateService Service, Guid Actor, Guid Workspace,
        Guid? Group, ProjectVisibility Visibility);

    private sealed class OptionsHandler : AuthorizationHandler<CreateRequirement, Attempt>
    {
        protected override async Task HandleRequirementAsync(AuthorizationHandlerContext context,
            CreateRequirement requirement, Attempt resource)
        {
            if (context.User.Identity?.IsAuthenticated != true ||
                context.User.FindFirst(ClaimTypes.NameIdentifier)?.Value != resource.Actor.ToString())
                throw new InvalidOperationException("Principal binding failed");

            var options = await resource.Service.GetCreateOptionsAsync(resource.Workspace);
            if (!options.IsSuccess)
            {
                RejectOnlyKnown(options.ErrorDetail?.Code);
                return;
            }

            var value = options.Value!;
            if (value.AllowedVisibilities.Contains(resource.Visibility) &&
                (resource.Group is Guid id ? value.Groups.Any(group => group.Id == id) : value.CanCreateUngrouped))
                context.Succeed(requirement);
        }
    }

    private static void RejectOnlyKnown(string? code)
    {
        if (code is not ("CapabilityDenied" or "InvalidStateTransition" or "NotFound" or "TenantMembershipRequired"))
            throw new InvalidOperationException($"Unclassified failure {code}");
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task IamComparisonAfterCommittedRevoke(bool retainRole)
    {
        await PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
        {
            var graph = await SeedAuthorityAsync(database, "revoke", grantProjectCreate: true);
            var actor = retainRole ? graph.OwnerUserId : graph.DelegatedUserId;
            if (retainRole)
                await AddWorkspaceCapabilityAsync(database, graph, actor, CapabilityKeys.ProjectCreate);

            await using var scope = CreateServiceScope(database, graph, actor, SystemRole.NormalUser);
            var before = await scope.Service.GetCreateOptionsAsync(graph.WorkspaceId);
            Assert.True(before.Value!.CanCreateUngrouped);
            await using (var writer = CreateTenantContext(database, graph))
            {
                var grant = await writer.Set<CapabilityGrant>().SingleAsync(g => g.SubjectUserId == actor);
                grant.RevokedAt = graph.Now;
                grant.VersionNo++;
                await writer.SaveChangesAsync();
            }

            var after = await scope.Service.GetCreateOptionsAsync(graph.WorkspaceId);
            Assert.Equal(retainRole, after.Value!.CanCreateUngrouped);
            var result = await scope.Service.CreateAsync(graph.WorkspaceId,
                new CanonicalCreateProjectRequest("After revoke"), Guid.NewGuid().ToString("N"));
            Assert.Equal(retainRole, result.IsSuccess);
            if (!retainRole) Assert.Equal("CapabilityDenied", result.ErrorDetail?.Code);
            await using var verify = CreateTenantContext(database, graph);
            Assert.Equal(retainRole ? 1 : 0, await verify.Projects.CountAsync());
        });
    }

    [Fact]
    public async Task IamComparison()
    {
        var directory = Environment.GetEnvironmentVariable("IAM_RUN")!;
        using var inputs = JsonDocument.Parse(await File.ReadAllTextAsync(Path.Combine(directory, "inputs.json")));
        var services = new ServiceCollection();
        services.AddLogging();
        services.AddAuthorizationCore();
        services.AddSingleton<IAuthorizationHandler, OptionsHandler>();
        await using var provider = services.BuildServiceProvider();
        var authorization = provider.GetRequiredService<IAuthorizationService>();
        var policy = new AuthorizationPolicyBuilder().RequireAuthenticatedUser()
            .AddRequirements(new CreateRequirement()).Build();

        await PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
        {
            foreach (var engine in new[] { "direct", "framework" })
            {
                var rows = new List<object>();
                var evidence = new List<object>();
                foreach (var row in inputs.RootElement.EnumerateArray())
                {
                    var id = row.GetProperty("id").GetString();
                    var input = row.GetProperty("inputs");
                    string? Read(string name) => input.GetProperty(name).GetString();
                    bool Flag(string name) => input.GetProperty(name).GetBoolean();
                    var graph = await SeedAuthorityAsync(database, "iam");
                    var actor = Flag("platformAdmin") ? graph.SystemAdminUserId :
                        Read("managedGroup") == "A" ? graph.GroupManagerUserId : graph.DelegatedUserId;
                    var workspace = Read("workspaceTenant") == Read("tenant") ? graph.WorkspaceId :
                        (await SeedAuthorityAsync(database, "foreign")).WorkspaceId;
                    Guid? group = Read("group") == "A" ? graph.GroupId : null;
                    await using (var db = CreateTenantContext(database, graph))
                    {
                        var second = new Group
                        {
                            TenantId = graph.TenantId, WorkspaceId = graph.WorkspaceId,
                            Name = "B", Slug = "b-" + Guid.NewGuid().ToString("N"),
                            GroupType = GroupType.Team, Status = GroupStatus.Active, CreatedByUserId = graph.OwnerUserId
                        };
                        db.Groups.Add(second);
                        if (Read("group") == "B") group = second.Id;
                        var member = await db.WorkspaceMembers.SingleOrDefaultAsync(m => m.UserId == actor);
                        if (Read("workspaceRole") is string role)
                            member!.Role = Enum.Parse<WorkspaceRole>(role, true);
                        else if (member != null) db.WorkspaceMembers.Remove(member);
                        if (!Flag("tenantMember"))
                            (await db.TenantUsers.SingleAsync(m => m.UserId == actor)).Status = TenantUserStatus.Suspended;
                        if (!Flag("userActive"))
                            (await db.Users.SingleAsync(u => u.Id == actor)).Status = UserStatus.Suspended;
                        if (!Flag("tenantActive"))
                            (await db.Tenants.SingleAsync(t => t.Id == graph.TenantId)).Status = TenantStatus.Suspended;
                        if (Read("workspaceState") == "archived")
                            (await db.Workspaces.SingleAsync()).Status = WorkspaceStatus.Archived;

                        void Seed(string field, string key, bool tenant = false)
                        {
                            var state = Read(field);
                            if (state == "absent") return;
                            var grant = NewWorkspaceGrant(graph.TenantId, graph.WorkspaceId, actor,
                                graph.OwnerUserId, key, graph.Now);
                            if (tenant)
                            {
                                grant.ScopeType = CapabilityScopeType.Tenant;
                                grant.ScopeId = graph.TenantId;
                            }
                            grant.GrantedAt = graph.Now.AddMinutes(state switch
                            {
                                "future" => 1, "starts-now" => 0,
                                "active" or "revoked" or "expires-now" => -1,
                                _ => throw new InvalidOperationException()
                            });
                            if (state == "expires-now") grant.ExpiresAt = graph.Now;
                            if (state == "revoked") grant.RevokedAt = graph.Now;
                            db.Add(grant);
                        }
                        Seed("createWorkspace", CapabilityKeys.ProjectCreate);
                        Seed("createTenant", CapabilityKeys.ProjectCreate, true);
                        Seed("visibilityGrant", CapabilityKeys.ProjectVisibilityManage);
                        await db.SaveChangesAsync();
                    }

                    await using var scope = CreateServiceScope(database, graph, actor,
                        Flag("platformAdmin") ? SystemRole.SystemAdmin : SystemRole.NormalUser);
                    var visibility = Enum.Parse<ProjectVisibility>(Read("visibility")!);
                    var request = new CanonicalCreateProjectRequest("Comparison", GroupId: group, Visibility: visibility);
                    var principal = new ClaimsPrincipal(new ClaimsIdentity(
                        [new Claim(ClaimTypes.NameIdentifier, actor.ToString())], "fixture"));
                    var timer = Stopwatch.StartNew();
                    var proceed = engine == "direct" || (await authorization.AuthorizeAsync(principal,
                        new Attempt(scope.Service, actor, workspace, group, visibility), policy)).Succeeded;
                    var result = proceed ? await scope.Service.CreateAsync(workspace, request, Guid.NewGuid().ToString("N")) : null;
                    timer.Stop();
                    if (result is { IsSuccess: false }) RejectOnlyKnown(result.ErrorDetail?.Code);
                    var allowed = result?.IsSuccess == true;
                    await using var verify = CreateTenantContext(database, graph);
                    var count = await verify.Projects.CountAsync();
                    Assert.Equal(allowed ? 1 : 0, count);
                    Assert.Equal(count, await verify.ProjectMembers.CountAsync());
                    Assert.Equal(count, await verify.AuditLogs.CountAsync(a => a.Action == "ProjectCreated"));
                    Assert.Equal(count, await verify.OutboxEvents.CountAsync(e => e.EventType == "Security.AuthorizationStateChanged.v1"));
                    rows.Add(new { id, outcome = allowed ? "allow" : "deny" });
                    evidence.Add(new { id, proceed, count, code = result?.ErrorDetail?.Code, ms = timer.Elapsed.TotalMilliseconds });
                }
                await File.WriteAllTextAsync(Path.Combine(directory, engine + ".json"), JsonSerializer.Serialize(rows));
                await File.WriteAllTextAsync(Path.Combine(directory, engine + "-effects.json"), JsonSerializer.Serialize(evidence));
            }
        });
    }
}
