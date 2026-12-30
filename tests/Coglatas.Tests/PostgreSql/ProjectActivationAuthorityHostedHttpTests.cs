using System.Net;
using Coglatas.Application.Common.Tenancy;
using Coglatas.Application.Projects;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using AdmissionHost = Coglatas.Tests.PostgreSql.ConversationAdmissionHostedHttpTests.AdmissionHost;

namespace Coglatas.Tests.PostgreSql;

[Trait("Scope", "WPC02D")]
[Trait("Category", "PostgreSQLIntegration")]
public sealed class ProjectActivationAuthorityHostedHttpTests
{
    [PostgreSqlFact]
    public Task ProjectRoleLossBeforeCommitRejectsActivationAndFreshRetry() =>
        VerifyAsync(Change.DemoteManager);

    [PostgreSqlFact]
    public Task WorkspaceMembershipRemovalBeforeCommitRejectsActivationAndFreshRetry() =>
        VerifyAsync(Change.RemoveMembership);

    [PostgreSqlFact]
    public Task SessionRevocationBeforeCommitRejectsActivation() =>
        VerifyAsync(Change.RevokeSession);

    [PostgreSqlFact]
    public Task ProjectRoleLossAfterFinalCheckWaitsForActivationCommit() =>
        VerifyAsync(Change.DemoteManager, activationFirst: true);

    private enum Change { DemoteManager, RemoveMembership, RevokeSession }

    private static Task VerifyAsync(Change change, bool activationFirst = false) =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var host = await AdmissionHost.CreateAsync(database);
                var projectId = await SeedAsync(host);
                var actorId = host.Actor.Id;
                var workspaceId = host.Workspace.Id;
                await host.LoginAsync();
                var tenant = new CurrentTenantService();
                tenant.SetTenant(host.Tenant.Id, host.Tenant.Slug);
                await using var reader = new AppDbContext(new DbContextOptionsBuilder<AppDbContext>()
                    .UseNpgsql(database).UseQueryTrackingBehavior(QueryTrackingBehavior.NoTracking).Options, tenant);
                var beforeEvents = await reader.OutboxEvents.CountAsync();
                Task<HttpResponseMessage> ActivateAsync() => host.PostAsync(
                    $"/api/projects/{projectId}/activate", new ActivateProjectRequest(1));

                await ProjectWriteBarrier.InstallBarrierAsync(database, activationFirst);
                await using var gate = new NpgsqlConnection(database);
                await gate.OpenAsync();
                await using var barrier = await gate.BeginTransactionAsync();
                await using (var command = new NpgsqlCommand("SELECT pg_advisory_xact_lock(3899, 3904)", gate, barrier))
                    await command.ExecuteNonQueryAsync();

                var activation = ActivateAsync();
                Task<int> writer;
                try
                {
                    var activatingPid = await ProjectWriteBarrier.WaitForBlockedBackendAsync(database, gate.ProcessID, activation);
                    writer = change switch
                    {
                        Change.DemoteManager => reader.ProjectMembers
                            .Where(m => m.ProjectId == projectId && m.UserId == actorId)
                            .ExecuteUpdateAsync(s => s.SetProperty(m => m.Role, ProjectRole.Viewer)),
                        Change.RemoveMembership => reader.WorkspaceMembers
                            .Where(m => m.WorkspaceId == workspaceId && m.UserId == actorId)
                            .ExecuteDeleteAsync(),
                        Change.RevokeSession => reader.Sessions.Where(s => s.UserId == actorId)
                            .ExecuteUpdateAsync(s => s.SetProperty(row => row.RevokedAt, DateTimeOffset.UtcNow)),
                        _ => throw new ArgumentOutOfRangeException(nameof(change))
                    };
                    if (activationFirst)
                        await ProjectWriteBarrier.WaitForBlockedBackendAsync(database, activatingPid, writer);
                    else
                        Assert.Equal(1, await writer.WaitAsync(TimeSpan.FromSeconds(10)));
                }
                finally
                {
                    await barrier.RollbackAsync();
                }

                using var response = await activation;
                Assert.Equal(1, await writer);
                Assert.Equal(activationFirst ? HttpStatusCode.OK : HttpStatusCode.Conflict, response.StatusCode);
                if (!activationFirst && change != Change.RevokeSession)
                {
                    using var retry = await ActivateAsync();
                    Assert.Equal(change == Change.RemoveMembership
                        ? HttpStatusCode.NotFound : HttpStatusCode.Forbidden, retry.StatusCode);
                }

                var expected = activationFirst ? 1 : 0;
                var project = await reader.Projects.SingleAsync(p => p.Id == projectId);
                Assert.Equal(activationFirst ? ProjectStatus.Active : ProjectStatus.Planning, project.Status);
                Assert.Equal(expected, await reader.AuditLogs.CountAsync(a =>
                    a.Action == "ProjectActivated" && a.EntityId == projectId));
                Assert.Equal(expected, await reader.OutboxEvents.CountAsync(e =>
                    e.EventType == "Projects.ProjectChanged.v1" && e.AggregateId == projectId));
                Assert.Equal(expected, await reader.TaskWorkflowDefinitions.CountAsync(d => d.ProjectId == projectId));
                Assert.Equal(expected, await reader.Conversations.CountAsync(c => c.ProjectId == projectId));
                if (!activationFirst)
                    Assert.Equal(beforeEvents, await reader.OutboxEvents.CountAsync());
            });

    private static async Task<Guid> SeedAsync(AdmissionHost host)
    {
        await using var scope = host.Services.CreateAsyncScope();
        scope.ServiceProvider.GetRequiredService<CurrentTenantService>().SetTenant(host.Tenant.Id, host.Tenant.Slug);
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var project = new Project
        {
            TenantId = host.Tenant.Id, WorkspaceId = host.Workspace.Id,
            OwnerUserId = host.Actor.Id, CreatedByUserId = host.Actor.Id,
            Name = "Activation authority", Slug = "activation-authority",
            Status = ProjectStatus.Planning, Visibility = ProjectVisibility.MembersOnly,
            ActivationState = ProjectActivationState.NeverActivated, VersionNo = 1
        };
        db.Projects.Add(project);
        db.ProjectMembers.Add(new ProjectMember
        {
            TenantId = host.Tenant.Id, ProjectId = project.Id, UserId = host.Actor.Id,
            Role = ProjectRole.Owner, JoinedAt = DateTimeOffset.UtcNow
        });
        await db.SaveChangesAsync();
        return project.Id;
    }
}
