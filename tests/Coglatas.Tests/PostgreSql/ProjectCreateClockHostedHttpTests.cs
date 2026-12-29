using System.Data.Common;
using System.Net;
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
    [PostgreSqlFact]
    [Trait("Category", "PostgreSQLIntegration")]
    public Task ProjectCreateClock_ExpiryAfterFinalCheckPermitsCommit() =>
        VerifyClockAsync(expire: true, aborts: 0, HttpStatusCode.Created);

    [PostgreSqlFact]
    [Trait("Category", "PostgreSQLIntegration")]
    public Task ProjectCreateClock_RetryAfterExpiryRejectsAllStagedEffects() =>
        VerifyClockAsync(expire: true, aborts: 1, HttpStatusCode.Forbidden);

    [PostgreSqlFact]
    [Trait("Category", "PostgreSQLIntegration")]
    public Task ProjectCreateClock_RetryCommitsOnlyOnceWithContinuousAuthority() =>
        VerifyClockAsync(expire: false, aborts: 1, HttpStatusCode.Created);

    [PostgreSqlFact]
    [Trait("Category", "PostgreSQLIntegration")]
    public Task ProjectCreateClock_ConflictsStopAtThreeAbortedAttempts() =>
        VerifyClockAsync(expire: false, aborts: 3, HttpStatusCode.Conflict);

    [PostgreSqlFact]
    [Trait("Category", "PostgreSQLIntegration")]
    public Task ProjectCreateClock_DeadlockAbortRetriesWithoutDuplicatingEffects() =>
        VerifyClockAsync(expire: false, aborts: 1, HttpStatusCode.Created, deadlock: true);

    private const string RetryTitle = "Creation under a database deadline";

    private static Task VerifyClockAsync(bool expire, int aborts, HttpStatusCode expected, bool deadlock = false) =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
        {
            var probe = new CommitClockProbe(aborts, deadlock);
            await using var app = await KanbanHostedTestApp.CreateAsync(database, services =>
                services.ConfigureDbContext<AppDbContext>(options => options.AddInterceptors(probe)));
            var g = app.Graph;
            var tenant = new CurrentTenantService();
            tenant.SetTenant(g.TenantA.Id, g.TenantA.Slug);
            await using var observer = new AppDbContext(new DbContextOptionsBuilder<AppDbContext>()
                .UseNpgsql(database).Options, tenant);
            var owner = await observer.Users.SingleAsync(u => u.Id == g.Workspace.CreatedByUserId);
            var admin = await app.LoginAsync(owner, g.TenantA);
            var actor = await app.LoginAsync(g.Manager, g.TenantA);
            // The fixture's application clock stays fixed across attempts. Only the database clock advances.
            if (expire)
                probe.DeadlineUtc = await observer.Database.SqlQuery<DateTimeOffset>(
                    $"SELECT clock_timestamp() + interval '5 seconds' AS \"Value\"").SingleAsync();

            using var grant = await admin.SendJsonAsync(HttpMethod.Post, "/api/tenant/capability-grants",
                new GrantCapabilityRequest(g.Manager.Id, CapabilityKeys.ProjectCreate,
                    CapabilityScopeType.Workspace, g.Workspace.Id, probe.DeadlineUtc));
            Assert.Equal(HttpStatusCode.OK, grant.StatusCode);

            static async Task<int[]> CountsAsync(AppDbContext observer) =>
            [
                await observer.Projects.CountAsync(),
                await observer.ProjectMembers.CountAsync(),
                await observer.IdempotencyRecords.CountAsync(r => r.ResourceType == "Project"),
                await observer.AuditLogs.CountAsync(a => a.Action == "ProjectCreated"),
                await observer.OutboxEvents.CountAsync(e => e.EventType == "Security.AuthorizationStateChanged.v1")
            ];
            var before = await CountsAsync(observer);
            using var response = await actor.SendJsonAsync(HttpMethod.Post,
                $"/api/workspaces/{g.Workspace.Id:D}/projects", new { title = RetryTitle },
                requestKey: Guid.NewGuid().ToString("N"));
            Assert.Equal(expected, response.StatusCode);
            Assert.Equal(aborts, probe.Aborted);
            Assert.Equal(Math.Min(3, aborts + 1), probe.StagedProjects.Count);
            Assert.Equal(probe.StagedProjects.Count, probe.StagedProjects.Distinct().Count());
            if (expire) Assert.True(probe.CrossedDeadline);
            var committed = expected == HttpStatusCode.Created ? 1 : 0;
            Assert.Equal(before.Select(n => n + committed), await CountsAsync(observer));
            Assert.Equal(committed, await observer.Projects.CountAsync(p => p.Name == RetryTitle));
        });

    private sealed class CommitClockProbe(int aborts, bool deadlock) : DbTransactionInterceptor, ISaveChangesInterceptor
    {
        public DateTimeOffset? DeadlineUtc { get; set; }
        public bool CrossedDeadline { get; private set; }
        public int Aborted { get; private set; }
        public List<Guid> StagedProjects { get; } = [];

        public ValueTask<int> SavedChangesAsync(SaveChangesCompletedEventData eventData, int result,
            CancellationToken cancellationToken = default)
        {
            var project = eventData.Context?.ChangeTracker.Entries<Project>()
                .SingleOrDefault(e => e.Entity.Name == RetryTitle);
            if (project is not null) StagedProjects.Add(project.Entity.Id);
            return ValueTask.FromResult(result);
        }

        public override async ValueTask<InterceptionResult> TransactionCommittingAsync(
            DbTransaction transaction, TransactionEventData eventData, InterceptionResult result,
            CancellationToken cancellationToken = default)
        {
            if (eventData.Context?.ChangeTracker.Entries<Project>().Any(e => e.Entity.Name == RetryTitle) != true)
                return result;

            await using var command = (NpgsqlCommand)transaction.Connection!.CreateCommand();
            command.Transaction = (NpgsqlTransaction)transaction;
            if (DeadlineUtc is { } deadline)
            {
                command.Parameters.AddWithValue("deadline", deadline);
                command.CommandText = "SELECT pg_sleep(GREATEST(0, EXTRACT(epoch FROM @deadline - clock_timestamp())))";
                await command.ExecuteNonQueryAsync(cancellationToken);
                command.CommandText = "SELECT clock_timestamp() >= @deadline";
                CrossedDeadline = await command.ExecuteScalarAsync(cancellationToken) is true;
                Assert.True(CrossedDeadline);
            }
            if (Aborted < aborts)
            {
                // Inject a real PostgreSQL transaction abort after F. Never synthesize a successful commit.
                command.CommandText = deadlock
                    ? "DO $$ BEGIN RAISE EXCEPTION 'fixture deadlock' USING ERRCODE = '40P01'; END $$"
                    : "DO $$ BEGIN RAISE EXCEPTION 'fixture abort' USING ERRCODE = '40001'; END $$";
                try
                {
                    await command.ExecuteNonQueryAsync(cancellationToken);
                }
                catch (PostgresException exception) when (exception.SqlState == (deadlock ? "40P01" : "40001"))
                {
                    Aborted++;
                    throw;
                }
            }
            return result;
        }
    }
}
