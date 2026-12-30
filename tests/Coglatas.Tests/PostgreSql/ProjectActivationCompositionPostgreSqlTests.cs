using System.Net;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Common.Tenancy;
using Coglatas.Application.Projects;
using Coglatas.Application.Realtime;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Infrastructure.Audit;
using Coglatas.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using AdmissionHost = Coglatas.Tests.PostgreSql.ConversationAdmissionHostedHttpTests.AdmissionHost;

namespace Coglatas.Tests.PostgreSql;

public sealed class ProjectActivationCompositionPostgreSqlTests
{
    [PostgreSqlFact]
    [Trait("Category", "PostgreSQLIntegration")]
    public Task AuthorizedHttpActivationUsesScopedPostgreSqlAdaptersAndCommitsEffects() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var host = await AdmissionHost.CreateAsync(database);
                var project = new Project
                {
                    TenantId = host.Tenant.Id,
                    WorkspaceId = host.Workspace.Id,
                    OwnerUserId = host.Actor.Id,
                    CreatedByUserId = host.Actor.Id,
                    Name = "Activation composition",
                    Slug = "activation-composition",
                    Status = ProjectStatus.Planning,
                    Visibility = ProjectVisibility.MembersOnly,
                    ActivationState = ProjectActivationState.NeverActivated,
                    VersionNo = 1
                };

                await using (var seedScope = host.Services.CreateAsyncScope())
                await using (var anotherScope = host.Services.CreateAsyncScope())
                {
                    var seedServices = seedScope.ServiceProvider;
                    var otherServices = anotherScope.ServiceProvider;
                    var db = AssertScoped<AppDbContext, AppDbContext>(seedServices, otherServices);
                    Assert.True(db.Database.IsNpgsql());
                    AssertScoped<IProjectActivationService, ProjectActivationService>(seedServices, otherServices);
                    AssertScoped<IProjectRepository, ProjectRepository>(seedServices, otherServices);
                    AssertScoped<IWorkspaceRepository, WorkspaceRepository>(seedServices, otherServices);
                    AssertScoped<ITenantRepository, TenantRepository>(seedServices, otherServices);
                    AssertScoped<IProjectGeneralActivationProvisioner, ProjectGeneralActivationProvisioner>(seedServices, otherServices);
                    AssertScoped<IProjectTaskWorkflowActivationProvisioner, ProjectTaskWorkflowActivationProvisioner>(seedServices, otherServices);
                    AssertScoped<IProjectActivationWorkflowStore, ProjectActivationWorkflowStore>(seedServices, otherServices);
                    AssertScoped<IBusinessInvalidationPublisher, BusinessInvalidationPublisher>(seedServices, otherServices);
                    AssertScoped<IProjectAuthorizationService, ProjectAuthorizationService>(seedServices, otherServices);
                    AssertScoped<IProjectActivationUnitOfWork, ProjectActivationUnitOfWork>(seedServices, otherServices);
                    AssertScoped<IAuditLogger, DbAuditLogger>(seedServices, otherServices);
                    AssertScoped<ITransactionalOutbox, TransactionalOutbox>(seedServices, otherServices);
                    AssertScoped<IOutboxEventRepository, OutboxEventRepository>(seedServices, otherServices);

                    seedServices.GetRequiredService<CurrentTenantService>().SetTenant(host.Tenant.Id, host.Tenant.Slug);
                    db.Projects.Add(project);
                    db.ProjectMembers.Add(new ProjectMember
                    {
                        TenantId = host.Tenant.Id,
                        ProjectId = project.Id,
                        UserId = host.Actor.Id,
                        Role = ProjectRole.Owner,
                        JoinedAt = DateTimeOffset.UtcNow
                    });
                    await db.SaveChangesAsync();
                }

                await host.LoginAsync();
                using var response = await host.PostAsync(
                    $"/api/projects/{project.Id}/activate", new ActivateProjectRequest(project.VersionNo));
                Assert.Equal(HttpStatusCode.OK, response.StatusCode);

                await using var readScope = host.Services.CreateAsyncScope();
                var readerServices = readScope.ServiceProvider;
                readerServices.GetRequiredService<CurrentTenantService>().SetTenant(host.Tenant.Id, host.Tenant.Slug);
                var reader = readerServices.GetRequiredService<AppDbContext>();
                var persisted = await reader.Projects.AsNoTracking().SingleAsync(item => item.Id == project.Id);
                Assert.Equal(ProjectActivationState.Activated, persisted.ActivationState);
                var audit = await reader.AuditLogs.AsNoTracking().SingleAsync(item =>
                    item.Action == "ProjectActivated" && item.EntityId == project.Id);
                Assert.Equal(host.Actor.Id, audit.ActorUserId);
                Assert.Equal(host.Tenant.Id, audit.TenantId);
                var @event = await reader.OutboxEvents.AsNoTracking().SingleAsync(item =>
                    item.EventType == "Projects.ProjectChanged.v1" && item.AggregateId == project.Id);
                Assert.Equal(host.Tenant.Id, @event.TenantId);
            });

    private static TImplementation AssertScoped<TContract, TImplementation>(
        IServiceProvider scope, IServiceProvider otherScope)
        where TContract : class
        where TImplementation : class, TContract
    {
        var instance = Assert.IsType<TImplementation>(scope.GetRequiredService<TContract>());
        Assert.Same(instance, scope.GetRequiredService<TContract>());
        Assert.NotSame(instance, otherScope.GetRequiredService<TContract>());
        return instance;
    }
}
