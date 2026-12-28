using Coglatas.Application.Projects;
using Coglatas.Domain.Enums;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Tests.PostgreSql;

public sealed partial class Wpc02CCanonicalProjectCreatePostgreSqlTests
{
    [PostgreSqlFact]
    [Trait("Category", "PostgreSQLIntegration")]
    public async Task ConcurrentRetryCommitsOneProjectMembershipAuditAndAuthorizationEvent()
    {
        var connectionString = PostgreSqlTestEnvironment.RequireConnectionString();
        await PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(connectionString, async database =>
        {
            var graph = await SeedAuthorityAsync(database, "concurrent");
            await using var first = CreateServiceScope(database, graph, graph.OwnerUserId, SystemRole.NormalUser);
            await using var second = CreateServiceScope(database, graph, graph.OwnerUserId, SystemRole.NormalUser);
            var request = new CanonicalCreateProjectRequest("Concurrent canonical project");

            var results = await Task.WhenAll(
                first.Service.CreateAsync(graph.WorkspaceId, request, "wpc02c-concurrent-create"),
                second.Service.CreateAsync(graph.WorkspaceId, request, "wpc02c-concurrent-create"));

            Assert.All(results, result => Assert.True(result.IsSuccess, result.Error));
            var firstProject = results[0].Value!;
            Assert.Equal(firstProject.Id, results[1].Value!.Id);
            var projectId = firstProject.Id;

            await using var verification = CreateTenantContext(database, graph);
            Assert.Equal(1, await verification.Projects.CountAsync());
            Assert.Equal(1, await verification.ProjectMembers.CountAsync(item => item.ProjectId == projectId));
            Assert.Equal(1, await verification.IdempotencyRecords.CountAsync(item => item.ResourceType == "Project"));
            Assert.Equal(1, await verification.AuditLogs.CountAsync(item =>
                item.Action == "ProjectCreated" && item.EntityId == projectId));
            Assert.Equal(1, await verification.OutboxEvents.CountAsync(item =>
                item.EventType == "Security.AuthorizationStateChanged.v1"));
        });
    }
}
