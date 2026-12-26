using Coglatas.Application.Common.Interfaces;
using Coglatas.Domain.MembershipAdmission;
using Coglatas.Infrastructure.MembershipAdmission;
using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace Coglatas.Tests.PostgreSql;

[Collection("PostgreSqlTaskV1")]
public sealed class WorkspaceAdmissionPostgreSqlTests
{
    private static readonly DateTimeOffset NowUtc = new(2026, 12, 14, 0, 0, 0, TimeSpan.Zero);

    [PostgreSqlFact]
    public Task PersistsScopedRequestsAndRejectsDuplicateStaleAndFullSubmissions() =>
        WithStoreAsync(async (factory, store, clock) =>
        {
            var scope = NewScope();
            var link = NewLink(scope, 2);
            await store.AddIssuedLinkAsync(link);
            var applicant = Guid.NewGuid();
            var firstId = Guid.NewGuid();
            var first = await store.TrySubmitAsync(scope, link.Id, firstId, applicant, 1);
            Assert.NotNull(first);
            Assert.Equal(WorkspaceAdmissionRequestStatus.Pending, first.Status);
            Assert.Equal(scope, first.Scope);
            Assert.Equal(applicant, first.ApplicantUserId);
            Assert.Null(await store.TrySubmitAsync(scope, link.Id, Guid.NewGuid(), applicant, 2));
            Assert.Null(await store.TrySubmitAsync(scope, link.Id, firstId, Guid.NewGuid(), 2));
            Assert.Null(await store.TrySubmitAsync(scope, link.Id, Guid.NewGuid(), Guid.NewGuid(), 1));
            Assert.Null(await store.TrySubmitAsync(new WorkspaceAdmissionScope(Guid.NewGuid(), scope.WorkspaceId),
                link.Id, Guid.NewGuid(), Guid.NewGuid(), 2));
            Assert.Null(await store.TrySubmitAsync(new WorkspaceAdmissionScope(scope.TenantId, Guid.NewGuid()),
                link.Id, Guid.NewGuid(), Guid.NewGuid(), 2));

            var secondId = Guid.NewGuid();
            Assert.NotNull(await store.TrySubmitAsync(scope, link.Id, secondId, Guid.NewGuid(), 2));
            Assert.Null(await store.TrySubmitAsync(scope, link.Id, Guid.NewGuid(), Guid.NewGuid(), 3));
            Assert.False(await store.TryReviewAsync(scope, link.Id, firstId, applicant, true, 1, 3));
            Assert.False(await store.TryReviewAsync(scope, link.Id, firstId, Guid.NewGuid(), true, 1, 2));
            clock.UtcNow = NowUtc.AddMinutes(1);
            var reviewer = Guid.NewGuid();
            Assert.True(await store.TryReviewAsync(scope, link.Id, firstId, reviewer, false, 1, 3));
            Assert.False(await store.TryReviewAsync(scope, link.Id, firstId, reviewer, true, 2, 3));
            Assert.Null(await store.TrySubmitAsync(scope, link.Id, Guid.NewGuid(), Guid.NewGuid(), 3));

            await using var db = factory.CreateDbContext();
            var persisted = await db.Set<WorkspaceAdmissionLink>().AsNoTracking().SingleAsync();
            Assert.Equal(scope, persisted.Scope);
            Assert.Equal(link.IssuerUserId, persisted.IssuerUserId);
            Assert.Equal(NowUtc.AddDays(1), persisted.ExpiresAtUtc);
            Assert.Equal(2, persisted.SubmittedRequestCount);
            Assert.Equal(3L, persisted.VersionNo);
            var requests = await db.Set<WorkspaceAdmissionRequest>().AsNoTracking().ToListAsync();
            Assert.Equal(2, requests.Count);
            var reviewed = Assert.Single(requests, row => row.Id == firstId);
            Assert.Equal(WorkspaceAdmissionRequestStatus.Rejected, reviewed.Status);
            Assert.Equal(reviewer, reviewed.ReviewedByUserId);
            Assert.Equal(NowUtc.AddMinutes(1), reviewed.ReviewedAtUtc);
            Assert.Equal(2L, reviewed.VersionNo);
            Assert.Equal(WorkspaceAdmissionRequestStatus.Pending, Assert.Single(requests, row => row.Id == secondId).Status);
        });

    [PostgreSqlFact]
    public Task ConcurrentLastSlotSubmissionsWaitOnTheSameLinkAndOnlyOneCommits() =>
        WithStoreAsync(async (factory, store, _) =>
        {
            var scope = NewScope();
            var link = NewLink(scope, 1);
            await store.AddIssuedLinkAsync(link);
            using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(30));
            await using var blocker = new NpgsqlConnection(factory.ConnectionString);
            await blocker.OpenAsync(deadline.Token);
            await using var held = await blocker.BeginTransactionAsync(deadline.Token);
            await LockAsync(blocker, held, link, deadline.Token);

            var first = store.TrySubmitAsync(scope, link.Id, Guid.NewGuid(), Guid.NewGuid(), 1, deadline.Token);
            var second = store.TrySubmitAsync(scope, link.Id, Guid.NewGuid(), Guid.NewGuid(), 1, deadline.Token);
            try
            {
                await WaitForBlockedWritersAsync(factory.ConnectionString, 2, deadline.Token);
            }
            finally
            {
                await held.RollbackAsync(CancellationToken.None);
                await Task.WhenAll(first, second);
            }

            var results = await Task.WhenAll(first, second);
            var winner = Assert.Single(results.OfType<WorkspaceAdmissionRequest>());
            await using var db = factory.CreateDbContext();
            var persisted = await db.Set<WorkspaceAdmissionLink>().AsNoTracking().SingleAsync(CancellationToken.None);
            var request = await db.Set<WorkspaceAdmissionRequest>().AsNoTracking().SingleAsync(CancellationToken.None);
            Assert.Equal(1, persisted.SubmittedRequestCount);
            Assert.Equal(2L, persisted.VersionNo);
            Assert.Equal(winner.Id, request.Id);
            Assert.Equal(winner.ApplicantUserId, request.ApplicantUserId);
        });

    [PostgreSqlFact]
    public Task FailedRequestInsertRollsBackTheReservedSlotAndVersion() =>
        WithStoreAsync(async (factory, store, _) =>
        {
            var scope = NewScope();
            var link = NewLink(scope, 1);
            await store.AddIssuedLinkAsync(link);
            await PostgreSqlMigrationTestDatabase.ExecuteAsync(factory.ConnectionString, """
                ALTER TABLE workspace_admission_requests
                ADD CONSTRAINT ck_admission_test_reject CHECK (false) NOT VALID
                """);
            var failure = await Assert.ThrowsAsync<DbUpdateException>(() =>
                store.TrySubmitAsync(scope, link.Id, Guid.NewGuid(), Guid.NewGuid(), 1));
            var provider = Assert.IsType<PostgresException>(failure.InnerException);
            Assert.Equal(PostgresErrorCodes.CheckViolation, provider.SqlState);
            Assert.Equal("ck_admission_test_reject", provider.ConstraintName);
            await using (var observer = factory.CreateDbContext())
            {
                var current = await observer.Set<WorkspaceAdmissionLink>().AsNoTracking().SingleAsync();
                Assert.Equal(0, current.SubmittedRequestCount);
                Assert.Equal(1L, current.VersionNo);
                Assert.Empty(await observer.Set<WorkspaceAdmissionRequest>().ToListAsync());
            }

            await PostgreSqlMigrationTestDatabase.ExecuteAsync(factory.ConnectionString,
                "ALTER TABLE workspace_admission_requests DROP CONSTRAINT ck_admission_test_reject");
            Assert.NotNull(await store.TrySubmitAsync(scope, link.Id, Guid.NewGuid(), Guid.NewGuid(), 1));
            await using var committed = factory.CreateDbContext();
            Assert.Equal(1, (await committed.Set<WorkspaceAdmissionLink>().SingleAsync()).SubmittedRequestCount);
            Assert.Single(await committed.Set<WorkspaceAdmissionRequest>().ToListAsync());
        });

    [PostgreSqlFact]
    public Task WaitingReviewObservesRevocationCommittedByTheLinkLockOwner() =>
        WithStoreAsync(async (factory, store, clock) =>
        {
            var scope = NewScope();
            var link = NewLink(scope, 1);
            await store.AddIssuedLinkAsync(link);
            var requestId = Guid.NewGuid();
            Assert.NotNull(await store.TrySubmitAsync(scope, link.Id, requestId, Guid.NewGuid(), 1));
            using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(30));
            await using var blocker = new NpgsqlConnection(factory.ConnectionString);
            await blocker.OpenAsync(deadline.Token);
            await using var held = await blocker.BeginTransactionAsync(deadline.Token);
            await LockAsync(blocker, held, link, deadline.Token);
            clock.UtcNow = NowUtc.AddMinutes(1);
            var revoker = Guid.NewGuid();
            await using (var command = new NpgsqlCommand("""
                UPDATE workspace_admission_links
                SET "RevokedAtUtc" = @now, "RevokedByUserId" = @actor,
                    "ChangedAtUtc" = @now, "VersionNo" = 3
                WHERE "TenantId" = @tenant AND "WorkspaceId" = @workspace AND "Id" = @id
                """, blocker, held))
            {
                command.Parameters.AddWithValue("now", clock.UtcNow);
                command.Parameters.AddWithValue("actor", revoker);
                AddScopeParameters(command, link);
                Assert.Equal(1, await command.ExecuteNonQueryAsync(deadline.Token));
            }
            var review = store.TryReviewAsync(scope, link.Id, requestId, Guid.NewGuid(), true, 1, 2, deadline.Token);
            var committed = false;
            try
            {
                await WaitForBlockedWritersAsync(factory.ConnectionString, 1, deadline.Token);
                await held.CommitAsync(deadline.Token);
                committed = true;
            }
            finally
            {
                if (!committed)
                    await held.RollbackAsync(CancellationToken.None);
                await review;
            }
            Assert.False(await review);
            Assert.False(await store.TryReviewAsync(scope, link.Id, requestId, Guid.NewGuid(), true, 1, 3, CancellationToken.None));
            Assert.Null(await store.TrySubmitAsync(scope, link.Id, Guid.NewGuid(), Guid.NewGuid(), 3, CancellationToken.None));
            await using var db = factory.CreateDbContext();
            var persisted = await db.Set<WorkspaceAdmissionLink>().SingleAsync(CancellationToken.None);
            Assert.Equal(revoker, persisted.RevokedByUserId);
            Assert.Equal(clock.UtcNow, persisted.RevokedAtUtc);
            Assert.Equal(3L, persisted.VersionNo);
            var request = await db.Set<WorkspaceAdmissionRequest>().SingleAsync(CancellationToken.None);
            Assert.Equal(WorkspaceAdmissionRequestStatus.Pending, request.Status);
            Assert.Equal(1L, request.VersionNo);
        });

    [PostgreSqlFact]
    public Task AWaitingSubmissionUsesCurrentTimeAfterTheLockAndDoesNotReserveAnExpiredSlot() =>
        WithStoreAsync(async (factory, store, clock) =>
        {
            var scope = NewScope();
            var link = NewLink(scope, 1);
            await store.AddIssuedLinkAsync(link);
            using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(30));
            await using var blocker = new NpgsqlConnection(factory.ConnectionString);
            await blocker.OpenAsync(deadline.Token);
            await using var held = await blocker.BeginTransactionAsync(deadline.Token);
            await LockAsync(blocker, held, link, deadline.Token);
            var submission = store.TrySubmitAsync(scope, link.Id, Guid.NewGuid(), Guid.NewGuid(), 1, deadline.Token);
            try
            {
                await WaitForBlockedWritersAsync(factory.ConnectionString, 1, deadline.Token);
                clock.UtcNow = link.ExpiresAtUtc;
            }
            finally
            {
                await held.RollbackAsync(CancellationToken.None);
                await submission;
            }
            Assert.Null(await submission);
            await using var db = factory.CreateDbContext();
            var current = await db.Set<WorkspaceAdmissionLink>().SingleAsync(CancellationToken.None);
            Assert.Equal(0, current.SubmittedRequestCount);
            Assert.Equal(1L, current.VersionNo);
            Assert.Empty(await db.Set<WorkspaceAdmissionRequest>().ToListAsync(CancellationToken.None));
        });

    [PostgreSqlFact]
    public Task StoreRevocationIsScopedTerminalAndLeavesExistingReviewRecordsIntact() =>
        WithStoreAsync(async (factory, store, clock) =>
        {
            var scope = NewScope();
            var link = NewLink(scope, 2);
            await store.AddIssuedLinkAsync(link);
            var requestId = Guid.NewGuid();
            Assert.NotNull(await store.TrySubmitAsync(scope, link.Id, requestId, Guid.NewGuid(), 1));
            var reviewer = Guid.NewGuid();
            Assert.True(await store.TryReviewAsync(scope, link.Id, requestId, reviewer, true, 1, 2));
            Assert.False(await store.TryRevokeAsync(NewScope(), link.Id, reviewer, 2));
            Assert.False(await store.TryRevokeAsync(scope, link.Id, reviewer, 1));
            clock.UtcNow = NowUtc.AddMinutes(1);
            Assert.True(await store.TryRevokeAsync(scope, link.Id, reviewer, 2));
            Assert.False(await store.TryRevokeAsync(scope, link.Id, reviewer, 3));
            Assert.Null(await store.TrySubmitAsync(scope, link.Id, Guid.NewGuid(), Guid.NewGuid(), 3));
            await using var db = factory.CreateDbContext();
            var persisted = await db.Set<WorkspaceAdmissionLink>().SingleAsync();
            Assert.Equal(clock.UtcNow, persisted.RevokedAtUtc);
            Assert.Equal(reviewer, persisted.RevokedByUserId);
            Assert.Equal(3L, persisted.VersionNo);
            Assert.Equal(1, persisted.SubmittedRequestCount);
            Assert.Equal(WorkspaceAdmissionRequestStatus.Approved,
                (await db.Set<WorkspaceAdmissionRequest>().SingleAsync()).Status);
        });

    [PostgreSqlFact]
    public Task DatabaseRejectsDuplicateApplicantsAndRequestsWithMismatchedLinkScope() =>
        WithStoreAsync(async (factory, store, _) =>
        {
            var scope = NewScope();
            var link = NewLink(scope, 2);
            await store.AddIssuedLinkAsync(link);
            Assert.NotNull(await store.TrySubmitAsync(scope, link.Id, Guid.NewGuid(), Guid.NewGuid(), 1));

            var duplicate = await Assert.ThrowsAsync<PostgresException>(() =>
                PostgreSqlMigrationTestDatabase.ExecuteAsync(factory.ConnectionString, """
                    INSERT INTO workspace_admission_requests
                        ("TenantId", "WorkspaceId", "LinkId", "Id", "ApplicantUserId",
                         "RequestedAtUtc", "Status", "VersionNo")
                    SELECT "TenantId", "WorkspaceId", "LinkId", @id, "ApplicantUserId",
                           "RequestedAtUtc", "Status", "VersionNo"
                    FROM workspace_admission_requests
                    """, ("id", Guid.NewGuid())));
            Assert.Equal(PostgresErrorCodes.UniqueViolation, duplicate.SqlState);

            var foreign = await Assert.ThrowsAsync<PostgresException>(() =>
                PostgreSqlMigrationTestDatabase.ExecuteAsync(factory.ConnectionString, """
                    INSERT INTO workspace_admission_requests
                        ("TenantId", "WorkspaceId", "LinkId", "Id", "ApplicantUserId",
                         "RequestedAtUtc", "Status", "VersionNo")
                    SELECT "TenantId", @workspace, "LinkId", @id, @applicant,
                           "RequestedAtUtc", "Status", "VersionNo"
                    FROM workspace_admission_requests
                    """, ("workspace", Guid.NewGuid()), ("id", Guid.NewGuid()), ("applicant", Guid.NewGuid())));
            Assert.Equal(PostgresErrorCodes.ForeignKeyViolation, foreign.SqlState);

            await using var db = factory.CreateDbContext();
            Assert.Single(await db.Set<WorkspaceAdmissionRequest>().AsNoTracking().ToListAsync());
            Assert.Equal(1, (await db.Set<WorkspaceAdmissionLink>().SingleAsync()).SubmittedRequestCount);
        });

    private static Task WithStoreAsync(Func<AdmissionFactory, PostgreSqlWorkspaceAdmissionStore<AdmissionContext>, MutableClock, Task> scenario) =>
        PostgreSqlMigrationTestDatabase.WithTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async connectionString =>
            {
                var factory = new AdmissionFactory(connectionString);
                await using (var db = factory.CreateDbContext())
                    await db.Database.EnsureCreatedAsync();

                var clock = new MutableClock();
                await scenario(factory, new PostgreSqlWorkspaceAdmissionStore<AdmissionContext>(factory, clock), clock);
            });

    private static WorkspaceAdmissionScope NewScope() => new(Guid.NewGuid(), Guid.NewGuid());

    private static WorkspaceAdmissionLink NewLink(WorkspaceAdmissionScope scope, int limit) =>
        WorkspaceAdmissionLink.Issue(Guid.NewGuid(), scope, Guid.NewGuid(), limit, NowUtc, NowUtc.AddDays(1));

    private static async Task LockAsync(NpgsqlConnection connection, NpgsqlTransaction transaction,
        WorkspaceAdmissionLink link, CancellationToken cancellationToken)
    {
        await using var command = new NpgsqlCommand("""
            SELECT 1 FROM workspace_admission_links
            WHERE "TenantId" = @tenant AND "WorkspaceId" = @workspace AND "Id" = @id
            FOR UPDATE
            """, connection, transaction);
        AddScopeParameters(command, link);
        Assert.Equal(1, await command.ExecuteScalarAsync(cancellationToken));
    }

    private static void AddScopeParameters(NpgsqlCommand command, WorkspaceAdmissionLink link)
    {
        command.Parameters.AddWithValue("tenant", link.Scope.TenantId);
        command.Parameters.AddWithValue("workspace", link.Scope.WorkspaceId);
        command.Parameters.AddWithValue("id", link.Id);
    }

    private static async Task WaitForBlockedWritersAsync(string connectionString, int expected,
        CancellationToken cancellationToken)
    {
        // The database is unique to the test. Only the candidate writes wait on
        // a lock; the held transaction and this observer are not waiting.
        await using var observer = new NpgsqlConnection(connectionString);
        await observer.OpenAsync(cancellationToken);
        await using var command = new NpgsqlCommand("""
            SELECT count(*) FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'
              AND cardinality(pg_blocking_pids(pid)) > 0
            """, observer);
        while (true)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (Convert.ToInt64(await command.ExecuteScalarAsync(cancellationToken)) >= expected)
                return;
            await Task.Delay(25, cancellationToken);
        }
    }

    private sealed class AdmissionContext(DbContextOptions<AdmissionContext> options) : DbContext(options)
    {
        protected override void OnModelCreating(ModelBuilder modelBuilder) =>
            WorkspaceAdmissionPersistenceModel.Configure(modelBuilder);
    }

    private sealed class AdmissionFactory(string connectionString) : IDbContextFactory<AdmissionContext>
    {
        public string ConnectionString { get; } = connectionString;

        public AdmissionContext CreateDbContext() =>
            new(new DbContextOptionsBuilder<AdmissionContext>().UseNpgsql(ConnectionString).Options);
    }

    private sealed class MutableClock : IClock
    {
        // The clock is changed only while the tested operation is blocked.
        private long _ticks = NowUtc.UtcTicks;

        public DateTimeOffset UtcNow
        {
            get => new(Interlocked.Read(ref _ticks), TimeSpan.Zero);
            set => Interlocked.Exchange(ref _ticks, value.UtcTicks);
        }
    }
}
