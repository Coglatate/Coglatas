using System.Data.Common;
using System.Diagnostics;
using System.Net;
using System.Text.Json;
using Coglatas.Application.Common.Tenancy;
using Coglatas.Application.Tenancy;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;

namespace Coglatas.Tests.PostgreSql;

public sealed partial class TaskV1Pr05KanbanHostedHttpTests
{
    private const string PendingProjectName = "Awaiting authority check";

    [PostgreSqlFact]
    [Trait("Category", "PostgreSQLIntegration")]
    public Task ProjectCreateCommitOrder_RevocationFirstRejectsAllCreationEffects() =>
        VerifyProjectCreateRaceAsync(CreateRace.RevokeFirst);

    [PostgreSqlFact]
    [Trait("Category", "PostgreSQLIntegration")]
    public Task ProjectCreateCommitOrder_RevocationWaitsForGuardedCommit() =>
        VerifyProjectCreateRaceAsync(CreateRace.CreateFirst);

    [PostgreSqlFact]
    [Trait("Category", "PostgreSQLIntegration")]
    public Task ProjectCreateCommitOrder_ContinuousTenantGrantSurvivesWorkspaceRevoke() =>
        VerifyProjectCreateRaceAsync(CreateRace.SurvivingGrant);

    [PostgreSqlFact]
    [Trait("Category", "PostgreSQLIntegration")]
    public Task ProjectCreateCommitOrder_RegrantDoesNotRevivePendingAttempt() =>
        VerifyProjectCreateRaceAsync(CreateRace.Regrant);

    private enum CreateRace { RevokeFirst, CreateFirst, SurvivingGrant, Regrant }

    private static Task VerifyProjectCreateRaceAsync(CreateRace race) =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
        {
            var hold = new ProjectCreateHold(atCommit: race == CreateRace.CreateFirst);
            await using var app = await KanbanHostedTestApp.CreateAsync(database, services =>
                services.ConfigureDbContext<AppDbContext>(options => options.AddInterceptors(hold)));
            var g = app.Graph;
            var tenant = new CurrentTenantService();
            tenant.SetTenant(g.TenantA.Id, g.TenantA.Slug);
            await using var observer = new AppDbContext(new DbContextOptionsBuilder<AppDbContext>()
                .UseNpgsql(database).UseQueryTrackingBehavior(QueryTrackingBehavior.NoTracking).Options, tenant);
            var owner = await observer.Users.SingleAsync(u => u.Id == g.Workspace.CreatedByUserId);
            var admin = await app.LoginAsync(owner, g.TenantA);
            var actor = await app.LoginAsync(g.Manager, g.TenantA);
            const string grants = "/api/tenant/capability-grants";
            var projects = $"/api/workspaces/{g.Workspace.Id:D}/projects";
            var key = Guid.NewGuid().ToString("N");
            Task<HttpResponseMessage> CreateAsync() => actor.SendJsonAsync(
                HttpMethod.Post, projects, new { title = PendingProjectName }, requestKey: key);
            async Task GrantAsync(CapabilityScopeType scope, Guid scopeId)
            {
                using var grant = await admin.SendJsonAsync(HttpMethod.Post, grants, new GrantCapabilityRequest(
                    g.Manager.Id, CapabilityKeys.ProjectCreate, scope, scopeId, null));
                Assert.Equal(HttpStatusCode.OK, grant.StatusCode);
            }

            await GrantAsync(CapabilityScopeType.Workspace, g.Workspace.Id);
            if (race == CreateRace.SurvivingGrant)
                await GrantAsync(CapabilityScopeType.Tenant, g.TenantA.Id);
            var slot = observer.Set<CapabilityGrant>().Where(c => c.ScopeId == g.Workspace.Id &&
                c.SubjectUserId == g.Manager.Id && c.CapabilityKey == CapabilityKeys.ProjectCreate);
            var grantId = (await slot.SingleAsync()).Id;
            var beforeProjects = await observer.Projects.CountAsync();
            var beforeMembers = await observer.ProjectMembers.CountAsync();
            var beforeClaims = await observer.IdempotencyRecords.CountAsync(i => i.ResourceType == "Project");
            var beforeAudits = await observer.AuditLogs.CountAsync(a => a.Action == "ProjectCreated");

            var pending = CreateAsync();
            Task<HttpResponseMessage> revoking;
            Guid projectId;
            try
            {
                Assert.Same(hold.Reached.Task, await Task.WhenAny(hold.Reached.Task, pending)
                    .WaitAsync(TimeSpan.FromSeconds(30)));
                var staged = await hold.Reached.Task;
                projectId = staged.ProjectId;
                revoking = admin.SendJsonAsync(HttpMethod.Post, $"{grants}/{grantId:D}/revoke", new { });
                if (race == CreateRace.CreateFirst)
                {
                    await ObserveRevocationWaitAsync(database, staged.BackendPid, revoking);
                    Assert.Null((await slot.SingleAsync()).RevokedAt);
                }
                else
                {
                    Assert.Equal(HttpStatusCode.OK, (await revoking.WaitAsync(TimeSpan.FromSeconds(15))).StatusCode);
                    Assert.NotNull((await slot.SingleAsync()).RevokedAt);
                    if (race == CreateRace.Regrant)
                        await GrantAsync(CapabilityScopeType.Workspace, g.Workspace.Id);
                }
                Assert.False(await observer.Projects.AnyAsync(p => p.Id == projectId));
            }
            finally
            {
                hold.Resume.TrySetResult();
            }

            using var revoked = await revoking;
            using var completed = await pending;
            Assert.Equal(HttpStatusCode.OK, revoked.StatusCode);
            var expected = race is CreateRace.SurvivingGrant or CreateRace.CreateFirst ? 1 : 0;
            Assert.Equal(expected == 1 ? HttpStatusCode.Created : HttpStatusCode.Forbidden, completed.StatusCode);
            if (expected == 0)
            {
                using var denial = JsonDocument.Parse(await completed.Content.ReadAsStringAsync());
                Assert.Equal("CapabilityDenied", denial.RootElement.GetProperty("error").GetProperty("code").GetString());
                Assert.Null(completed.Headers.Location);
            }

            Assert.Equal(beforeProjects + expected, await observer.Projects.CountAsync());
            Assert.Equal(beforeMembers + expected, await observer.ProjectMembers.CountAsync());
            Assert.Equal(beforeClaims + expected, await observer.IdempotencyRecords.CountAsync(i => i.ResourceType == "Project"));
            Assert.Equal(beforeAudits + expected, await observer.AuditLogs.CountAsync(a => a.Action == "ProjectCreated"));
            Assert.Equal(expected, await observer.Projects.CountAsync(p => p.Id == projectId));
            Assert.Equal(expected, await observer.ProjectMembers.CountAsync(m =>
                m.ProjectId == projectId && m.Role == ProjectRole.Owner && m.UserId == g.Manager.Id));
            Assert.Equal(expected, await observer.AuditLogs.CountAsync(a =>
                a.EntityId == projectId && a.Action == "ProjectCreated"));

            var current = await slot.SingleAsync();
            Assert.Equal(grantId, current.Id);
            Assert.Equal(race == CreateRace.Regrant ? 3 : 2, current.VersionNo);
            Assert.Equal(race != CreateRace.Regrant, current.RevokedAt.HasValue);
            Assert.Equal(1, await observer.AuditLogs.CountAsync(a =>
                a.EntityId == grantId && a.Action == "CapabilityRevoked"));
            var events = await observer.OutboxEvents.Where(e => e.EventType == "Security.AuthorizationStateChanged.v1"
                && e.AggregateId == g.Manager.Id).Select(e => e.PayloadJson).ToListAsync();
            var changes = events.Select(json =>
            {
                using var envelope = JsonDocument.Parse(json);
                var payload = envelope.RootElement.GetProperty("payload");
                return (Scope: payload.GetProperty("scopeType").GetString(), Id: payload.GetProperty("scopeId").GetGuid(),
                    Change: payload.GetProperty("change").GetString());
            }).ToList();
            Assert.Single(changes, c => c == ("capability", grantId, "revoked"));
            Assert.Equal(expected, changes.Count(c => c == ("Project", projectId, "granted")));
            Assert.Equal(expected, changes.Count(c => c.Scope == "Project"));

            // A rejected attempt must not claim the key. A later request checks today's authority.
            using var next = await CreateAsync();
            Assert.Equal(race is CreateRace.Regrant or CreateRace.SurvivingGrant
                ? HttpStatusCode.Created : HttpStatusCode.Forbidden, next.StatusCode);
            Assert.Equal(beforeProjects + (race == CreateRace.RevokeFirst ? 0 : 1), await observer.Projects.CountAsync());
        });

    private static async Task ObserveRevocationWaitAsync(string database, int blocker, Task<HttpResponseMessage> revoking)
    {
        var watch = Stopwatch.StartNew();
        while (!revoking.IsCompleted && watch.Elapsed < TimeSpan.FromSeconds(10))
        {
            if (await PostgreSqlMigrationTestDatabase.ScalarAsync<bool>(database, """
                SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname = current_database()
                    AND wait_event_type = 'Lock' AND @blocker = ANY(pg_blocking_pids(pid)))
                """, ("blocker", blocker))) return;
            await Task.Delay(25);
        }
        Assert.Fail("The HTTP revocation did not wait behind the protected creation transaction.");
    }

    // Pause only the first staged creation. The guard, mutation and revocation all use the normal host.
    private sealed class ProjectCreateHold(bool atCommit) : DbTransactionInterceptor, ISaveChangesInterceptor
    {
        public TaskCompletionSource<(Guid ProjectId, int BackendPid)> Reached { get; } =
            new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Resume { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public async ValueTask<int> SavedChangesAsync(SaveChangesCompletedEventData eventData, int result,
            CancellationToken cancellationToken = default)
        {
            if (!atCommit) await PauseAsync(eventData.Context, cancellationToken);
            return result;
        }

        public override async ValueTask<InterceptionResult> TransactionCommittingAsync(
            DbTransaction transaction, TransactionEventData eventData, InterceptionResult result,
            CancellationToken cancellationToken = default)
        {
            if (atCommit) await PauseAsync(eventData.Context, cancellationToken);
            return result;
        }

        private async Task PauseAsync(DbContext? context, CancellationToken cancellationToken)
        {
            if (context is null || Reached.Task.IsCompleted) return;
            var project = context.ChangeTracker.Entries<Project>().SingleOrDefault(e =>
                e.State == EntityState.Unchanged && e.Entity.Name == PendingProjectName);
            if (project is null) return;
            var connection = (NpgsqlConnection)context.Database.GetDbConnection();
            Reached.SetResult((project.Entity.Id, connection.ProcessID));
            await Resume.Task.WaitAsync(TimeSpan.FromSeconds(30), cancellationToken);
        }
    }
}
