using Coglatas.Application.Common.Tenancy;
using Coglatas.Application.Tenancy;
using Coglatas.Application.Workspaces;
using Coglatas.Domain.Enums;
using Coglatas.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Tests.PostgreSql;

public sealed partial class Wpc02BCapabilityGrantWorkspaceGeneralPostgreSqlTests
{
    [PostgreSqlFact]
    [Trait("Category", "PostgreSQLIntegration")]
    public Task WorkspaceCreationMatrixRequiresTenantMembershipAndIndependentCurrentAuthority() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), VerifyWorkspaceCreationMatrixAsync);

    private static async Task VerifyWorkspaceCreationMatrixAsync(string database)
    {
        var currentTenant = new CurrentTenantService();
        var options = new DbContextOptionsBuilder<AppDbContext>().UseNpgsql(database).Options;
        await using var writer = new AppDbContext(options, currentTenant);
        var graph = await SeedTenantWorkspaceAsync(writer, currentTenant, "role-matrix");
        var now = new DateTimeOffset(2026, 12, 29, 0, 0, 0, TimeSpan.Zero);
        var grant = NewTenantGrant(graph.Tenant.Id, graph.User.Id, now);
        writer.Add(grant);

        var cases = 0;
        var allowed = 0;
        foreach (var platform in new[] { SystemRole.NormalUser, SystemRole.PlatformAdmin })
        foreach (var role in Enum.GetValues<TenantUserRole>())
        foreach (var status in new[] { TenantUserStatus.Active, TenantUserStatus.Suspended })
        foreach (var state in new[] { "current", "revoked", "future", "expired" })
        {
            graph.User.SystemRole = platform;
            graph.TenantUser.Role = role;
            graph.TenantUser.Status = status;
            grant.GrantedAt = state == "future" ? now.AddMinutes(1) : now.AddMinutes(-1);
            grant.ExpiresAt = state == "expired" ? now : null;
            grant.RevokedAt = state == "revoked" ? now : null;
            grant.VersionNo++;
            await writer.SaveChangesAsync();

            await using var reader = new AppDbContext(options, currentTenant);
            var tenants = new TenantRepository(reader);
            var workspaces = new WorkspaceRepository(reader);
            var evaluator = new CapabilityGrantEvaluator(new CapabilityGrantRepository(reader),
                tenants, workspaces, currentTenant, new FixedClock(now));
            var authorization = new WorkspaceAuthorizationService(new UserRepository(reader),
                workspaces, new TenantAuthorizationService(tenants), evaluator);

            var expected = status == TenantUserStatus.Active &&
                (role is TenantUserRole.Owner or TenantUserRole.Admin || state == "current");
            var actual = await authorization.CanCreateWorkspace(graph.User.Id, graph.Tenant.Id);
            Assert.Equal(expected, actual);
            if (actual) allowed++;
            cases++;
        }

        Assert.Equal(80, cases);
        Assert.Equal(22, allowed);
    }
}
