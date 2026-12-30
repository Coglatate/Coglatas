using System.Net;
using Coglatas.Application.Common.Tenancy;
using Coglatas.Domain.Enums;
using Coglatas.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace Coglatas.Tests.PostgreSql;

public sealed partial class TaskV1Pr05KanbanHostedHttpTests
{
    [PostgreSqlFact]
    [Trait("Category", "PostgreSQLIntegration")]
    public Task TaskDetailsRoleLossAbortsPatchAndDeniesRetry() =>
        VerifyTaskDetailsAuthorityAsync(patchFirst: false);

    [PostgreSqlFact]
    [Trait("Category", "PostgreSQLIntegration")]
    public Task TaskDetailsRoleLossWaitsBehindProtectedPatch() =>
        VerifyTaskDetailsAuthorityAsync(patchFirst: true);

    private static Task VerifyTaskDetailsAuthorityAsync(bool patchFirst) =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var host = await KanbanHostedTestApp.CreateAsync(database);
                var graph = host.Graph;
                var client = await host.LoginAsync(graph.Manager, graph.TenantA);
                var tenant = new CurrentTenantService();
                tenant.SetTenant(graph.TenantA.Id, graph.TenantA.Slug);
                await using var reader = new AppDbContext(new DbContextOptionsBuilder<AppDbContext>()
                    .UseNpgsql(database).UseQueryTrackingBehavior(QueryTrackingBehavior.NoTracking).Options, tenant);
                var taskId = graph.VisibleTask.Id;
                var before = await reader.TaskItems.SingleAsync(t => t.Id == taskId);
                var outbox = await reader.OutboxEvents.CountAsync();
                var watches = await reader.WorkItemWatchStates.CountAsync(w => w.TaskItemId == taskId);
                const string title = "Task authority fixture";
                Task<HttpResponseMessage> UpdateAsync(long version) => client.SendJsonAsync(
                    HttpMethod.Patch, $"/api/tasks/{taskId}", new
                    {
                        title, priority = (int)TaskPriority.Medium, progressPercent = 0, expectedVersion = version
                    });

                await ProjectWriteBarrier.InstallBarrierAsync(database, patchFirst, taskDetails: true);
                await using var gate = new NpgsqlConnection(database);
                await gate.OpenAsync();
                await using var barrier = await gate.BeginTransactionAsync();
                await using (var command = new NpgsqlCommand("SELECT pg_advisory_xact_lock(3899, 3904)", gate, barrier))
                    await command.ExecuteNonQueryAsync();

                var patch = UpdateAsync(before.VersionNo);
                Task<int> writer;
                try
                {
                    var pid = await ProjectWriteBarrier.WaitForBlockedBackendAsync(database, gate.ProcessID, patch);
                    writer = reader.ProjectMembers
                        .Where(m => m.ProjectId == graph.Project.Id && m.UserId == graph.Manager.Id)
                        .ExecuteUpdateAsync(s => s.SetProperty(m => m.Role, ProjectRole.Viewer));
                    if (patchFirst)
                        await ProjectWriteBarrier.WaitForBlockedBackendAsync(database, pid, writer);
                    else
                        Assert.Equal(1, await writer.WaitAsync(TimeSpan.FromSeconds(10)));
                }
                finally
                {
                    await barrier.RollbackAsync();
                }

                using var response = await patch;
                Assert.Equal(1, await writer);
                Assert.Equal(patchFirst ? HttpStatusCode.OK : HttpStatusCode.Conflict, response.StatusCode);
                var expected = patchFirst ? 1 : 0;
                var after = await reader.TaskItems.SingleAsync(t => t.Id == taskId);
                Assert.Equal(before.VersionNo + expected, after.VersionNo);
                Assert.Equal(patchFirst ? title : before.Title, after.Title);
                using var retry = await UpdateAsync(after.VersionNo);
                Assert.Equal(HttpStatusCode.Forbidden, retry.StatusCode);
                Assert.Equal(expected, await reader.AuditLogs.CountAsync(a =>
                    a.Action == "TaskDetailsUpdated" && a.EntityId == taskId));
                Assert.Equal(expected, await reader.OutboxEvents.CountAsync(e =>
                    e.EventType == "Projects.TaskChanged.v1" && e.AggregateId == taskId));
                if (!patchFirst)
                {
                    Assert.Equal(outbox, await reader.OutboxEvents.CountAsync());
                    Assert.Equal(watches, await reader.WorkItemWatchStates.CountAsync(w => w.TaskItemId == taskId));
                }
            });
}
