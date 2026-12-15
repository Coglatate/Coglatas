using System.Text.Json;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.MembershipAdmission;
using Coglatas.Domain.Enums;
using Coglatas.Domain.MembershipAdmission;
using Coglatas.Infrastructure.MembershipAdmission;
using Coglatas.Infrastructure.Security;
using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace Coglatas.Tests.PostgreSql;

[Collection("PostgreSqlTaskV1")]
public sealed class WorkspaceAdmissionCommandPostgreSqlTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 14, 0, 0, 0, TimeSpan.Zero);

    [PostgreSqlFact]
    public Task AuthorizedIssuancePersistsOnlyHashAndSubmissionResolvesCurrentTenantLink() =>
        WithFixtureAsync(async fixture =>
        {
            var manager = fixture.Manager();
            var issued = await fixture.Commands(manager).IssueAsync(fixture.WorkspaceId, 2, 7);
            Assert.NotNull(issued);
            Assert.Equal(fixture.WorkspaceId, issued.WorkspaceId);
            Assert.Equal(2, issued.RequestLimit);
            Assert.Equal(Now.AddDays(7), issued.ExpiresAtUtc);
            Assert.Equal(1L, issued.VersionNo);
            Assert.True(WorkspaceAdmissionCredentials.IsCanonicalToken(issued.Token));
            Assert.False(JsonSerializer.Serialize(issued).Contains(issued.Token, StringComparison.Ordinal));
            Assert.Equal(nameof(WorkspaceAdmissionIssuedLink), issued.ToString());

            var expectedHash = fixture.Credentials.HashForLookup(issued.Token);
            Assert.True(await PostgreSqlMigrationTestDatabase.ScalarAsync<bool>(fixture.Factory.ConnectionString, """
                SELECT count(*) = 1 AND bool_and("TokenHash" = @hash)
                FROM workspace_admission_credentials
                WHERE "TenantId" = @tenant AND "WorkspaceId" = @workspace AND "LinkId" = @link
                """, ("hash", expectedHash), ("tenant", fixture.TenantId),
                ("workspace", fixture.WorkspaceId), ("link", issued.LinkId)));

            var applicant = fixture.Applicant();
            var command = fixture.Commands(applicant);
            var receipt = await command.SubmitAsync(issued.Token);
            Assert.NotNull(receipt);
            Assert.Equal(fixture.WorkspaceId, receipt.WorkspaceId);
            Assert.Equal(WorkspaceAdmissionRequestStatus.Pending, receipt.Status);
            Assert.Null(await command.SubmitAsync(issued.Token));
            Assert.Null(await fixture.Commands(fixture.Applicant(verified: false)).SubmitAsync(issued.Token));
            Assert.Null(await fixture.Commands(fixture.Applicant(tenantId: Guid.NewGuid())).SubmitAsync(issued.Token));
            Assert.Null(await command.SubmitAsync(new string('a', 63)));
            Assert.Null(await command.SubmitAsync(new string('z', 64)));

            await using var db = fixture.Factory.CreateDbContext();
            var link = await db.Set<WorkspaceAdmissionLink>().AsNoTracking().SingleAsync();
            var request = await db.Set<WorkspaceAdmissionRequest>().AsNoTracking().SingleAsync();
            Assert.Equal(fixture.TenantId, link.TenantId);
            Assert.Equal(manager.UserId, link.IssuerUserId);
            Assert.Equal(1, link.SubmittedRequestCount);
            Assert.Equal(2L, link.VersionNo);
            Assert.Equal(receipt.RequestId, request.Id);
            Assert.Equal(applicant.UserId, request.ApplicantUserId);
            Assert.Equal(link.Scope, request.Scope);
            Assert.Equal(WorkspaceAdmissionRequestStatus.Pending, request.Status);
            Assert.Null(request.ReviewedAtUtc);
            Assert.True(fixture.Authority.Reads >= 3);
        });

    [PostgreSqlFact]
    public Task InvalidIdentitySettingsAndMissingOrForeignAuthorityDoNotIssueLinks() =>
        WithFixtureAsync(async fixture =>
        {
            var manager = fixture.Manager();
            var command = fixture.Commands(manager);
            Assert.Null(await command.IssueAsync(fixture.WorkspaceId, 0, 7));
            Assert.Null(await command.IssueAsync(fixture.WorkspaceId, 501, 7));
            Assert.Null(await command.IssueAsync(fixture.WorkspaceId, 1, 31));
            Assert.Null(await command.IssueAsync(Guid.Empty, 1, 7));
            manager.IsAuthenticated = false;
            Assert.Null(await command.IssueAsync(fixture.WorkspaceId, 1, 7));
            manager.IsAuthenticated = true;
            var originalSession = manager.SessionId;
            manager.SessionId = null;
            Assert.Null(await command.IssueAsync(fixture.WorkspaceId, 1, 7));
            manager.SessionId = originalSession;
            Assert.Equal(0, fixture.Authority.Reads);

            Assert.Null(await fixture.Commands(fixture.Applicant()).IssueAsync(fixture.WorkspaceId, 1, 7));
            Assert.Null(await command.IssueAsync(Guid.NewGuid(), 1, 7));
            fixture.Authority.Transform = facts => facts with { SessionId = Guid.NewGuid() };
            Assert.Null(await command.IssueAsync(fixture.WorkspaceId, 1, 7));
            Assert.Equal(0L, await CountCredentialsAsync(fixture));
            await using var db = fixture.Factory.CreateDbContext();
            Assert.Empty(await db.Set<WorkspaceAdmissionLink>().ToListAsync());
            Assert.Empty(await db.Set<WorkspaceAdmissionRequest>().ToListAsync());
        });

    [PostgreSqlFact]
    public Task ConcurrentVerifiedApplicantsCannotExceedTheLastSlot() =>
        WithFixtureAsync(async fixture =>
        {
            var issued = await fixture.Commands(fixture.Manager()).IssueAsync(fixture.WorkspaceId, 1, 1);
            Assert.NotNull(issued);
            var first = fixture.Applicant();
            var second = fixture.Applicant();
            using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(30));

            var results = await Task.WhenAll(
                fixture.Commands(first).SubmitAsync(issued.Token, deadline.Token),
                fixture.Commands(second).SubmitAsync(issued.Token, deadline.Token));
            var winner = Assert.Single(results.OfType<WorkspaceAdmissionSubmissionReceipt>());
            await using var db = fixture.Factory.CreateDbContext();
            var link = await db.Set<WorkspaceAdmissionLink>().AsNoTracking().SingleAsync(CancellationToken.None);
            var request = await db.Set<WorkspaceAdmissionRequest>().AsNoTracking().SingleAsync(CancellationToken.None);
            Assert.Equal(1, link.SubmittedRequestCount);
            Assert.Equal(2L, link.VersionNo);
            Assert.Equal(winner.RequestId, request.Id);
            Assert.Contains(request.ApplicantUserId, new[] { first.UserId!.Value, second.UserId!.Value });
        });

    [PostgreSqlFact]
    public Task FailedHashInsertDoesNotCommitAnUnusableLink() =>
        WithFixtureAsync(async fixture =>
        {
            await PostgreSqlMigrationTestDatabase.ExecuteAsync(fixture.Factory.ConnectionString, """
                ALTER TABLE workspace_admission_credentials
                ADD CONSTRAINT ck_admission_test_hash_insert CHECK (false) NOT VALID
                """);
            var command = fixture.Commands(fixture.Manager());
            var failure = await Assert.ThrowsAsync<DbUpdateException>(() =>
                command.IssueAsync(fixture.WorkspaceId, 1, 7));
            var provider = Assert.IsType<PostgresException>(failure.InnerException);
            Assert.Equal(PostgresErrorCodes.CheckViolation, provider.SqlState);
            Assert.Equal("ck_admission_test_hash_insert", provider.ConstraintName);
            await using (var observer = fixture.Factory.CreateDbContext())
                Assert.Empty(await observer.Set<WorkspaceAdmissionLink>().AsNoTracking().ToListAsync());
            Assert.Equal(0L, await CountCredentialsAsync(fixture));

            await PostgreSqlMigrationTestDatabase.ExecuteAsync(fixture.Factory.ConnectionString,
                "ALTER TABLE workspace_admission_credentials DROP CONSTRAINT ck_admission_test_hash_insert");
            Assert.NotNull(await command.IssueAsync(fixture.WorkspaceId, 1, 7));
            Assert.Equal(1L, await CountCredentialsAsync(fixture));
        });

    [PostgreSqlFact]
    public Task RevokedOrExpiredIssuedLinkCannotReserveAnotherSlot() =>
        WithFixtureAsync(async fixture =>
        {
            var manager = fixture.Manager();
            var commands = fixture.Commands(manager);
            var revoked = await commands.IssueAsync(fixture.WorkspaceId, 2, 1);
            var expired = await commands.IssueAsync(fixture.WorkspaceId, 2, 1);
            Assert.NotNull(revoked);
            Assert.NotNull(expired);

            var applicant = fixture.Commands(fixture.Applicant());
            Assert.False(await applicant.RevokeAsync(fixture.WorkspaceId, revoked.LinkId, revoked.VersionNo));
            Assert.False(await commands.RevokeAsync(Guid.NewGuid(), revoked.LinkId, revoked.VersionNo));
            Assert.False(await commands.RevokeAsync(fixture.WorkspaceId, revoked.LinkId, revoked.VersionNo + 1));
            Assert.True(await commands.RevokeAsync(fixture.WorkspaceId, revoked.LinkId, revoked.VersionNo));
            Assert.False(await commands.RevokeAsync(fixture.WorkspaceId, revoked.LinkId, revoked.VersionNo + 1));
            Assert.Null(await applicant.SubmitAsync(revoked.Token));
            fixture.Clock.UtcNow = expired.ExpiresAtUtc;
            Assert.Null(await applicant.SubmitAsync(expired.Token));
            await using var db = fixture.Factory.CreateDbContext();
            Assert.All(await db.Set<WorkspaceAdmissionLink>().AsNoTracking().ToListAsync(),
                link => Assert.Equal(0, link.SubmittedRequestCount));
            Assert.Empty(await db.Set<WorkspaceAdmissionRequest>().ToListAsync());
        });

    [PostgreSqlFact]
    public Task BulkReviewCommitsAllSelectedDecisionsWithoutChangingCapacity() =>
        WithFixtureAsync(async fixture =>
        {
            var command = fixture.Commands(fixture.Manager());
            var issued = await command.IssueAsync(fixture.WorkspaceId, 2, 7);
            Assert.NotNull(issued);
            var first = await fixture.Commands(fixture.Applicant()).SubmitAsync(issued.Token);
            var second = await fixture.Commands(fixture.Applicant()).SubmitAsync(issued.Token);
            Assert.NotNull(first);
            Assert.NotNull(second);
            WorkspaceAdmissionReviewItem[] items =
            [
                new(issued.LinkId, first.RequestId, 1, 3),
                new(issued.LinkId, second.RequestId, 1, 3)
            ];

            Assert.False(await fixture.Commands(fixture.Applicant()).ReviewBatchAsync(fixture.WorkspaceId, true, items));
            Assert.False(await command.ReviewBatchAsync(Guid.NewGuid(), true, items));
            Assert.True(await command.ReviewBatchAsync(fixture.WorkspaceId, true, items));
            Assert.False(await command.ReviewBatchAsync(fixture.WorkspaceId, false, items));

            await using var db = fixture.Factory.CreateDbContext();
            var rows = await db.Set<WorkspaceAdmissionRequest>().AsNoTracking().ToListAsync();
            Assert.Equal(2, rows.Count);
            Assert.All(rows, row =>
            {
                Assert.Equal(WorkspaceAdmissionRequestStatus.Approved, row.Status);
                Assert.Equal(2L, row.VersionNo);
                Assert.Equal(Now, row.ReviewedAtUtc);
                Assert.NotNull(row.ReviewedByUserId);
            });
            var link = await db.Set<WorkspaceAdmissionLink>().SingleAsync();
            Assert.Equal(2, link.SubmittedRequestCount);
            Assert.Equal(3L, link.VersionNo);
        });

    [PostgreSqlFact]
    public Task InvalidLastItemAndIneligibleApplicantLeaveEveryRequestPending() =>
        WithFixtureAsync(async fixture =>
        {
            var command = fixture.Commands(fixture.Manager());
            var issued = await command.IssueAsync(fixture.WorkspaceId, 2, 7);
            Assert.NotNull(issued);
            var first = await fixture.Commands(fixture.Applicant()).SubmitAsync(issued.Token);
            var secondActor = fixture.Applicant();
            var second = await fixture.Commands(secondActor).SubmitAsync(issued.Token);
            Assert.NotNull(first);
            Assert.NotNull(second);
            var one = new WorkspaceAdmissionReviewItem(issued.LinkId, first.RequestId, 1, 3);
            var two = new WorkspaceAdmissionReviewItem(issued.LinkId, second.RequestId, 1, 3);

            Assert.False(await command.ReviewBatchAsync(fixture.WorkspaceId, true, [one, one]));
            Assert.False(await command.ReviewBatchAsync(fixture.WorkspaceId, true, [one, two with { ExpectedLinkVersionNo = 2 }]));
            Assert.False(await command.ReviewBatchAsync(fixture.WorkspaceId, true, [one, two with { ExpectedRequestVersionNo = 2 }]));
            Assert.False(await command.ReviewBatchAsync(fixture.WorkspaceId, true, [one, two with { RequestId = Guid.NewGuid() }]));
            fixture.Authority.IneligibleApplicantId = secondActor.UserId;
            Assert.False(await command.ReviewBatchAsync(fixture.WorkspaceId, true, [one, two]));

            await using (var observer = fixture.Factory.CreateDbContext())
            {
                var rows = await observer.Set<WorkspaceAdmissionRequest>().AsNoTracking().ToListAsync();
                Assert.Equal(2, rows.Count);
                Assert.All(rows, row =>
                {
                    Assert.Equal(WorkspaceAdmissionRequestStatus.Pending, row.Status);
                    Assert.Equal(1L, row.VersionNo);
                    Assert.Null(row.ReviewedAtUtc);
                });
            }

            // Rejection does not imply a current applicant is eligible to join.
            Assert.True(await command.ReviewBatchAsync(fixture.WorkspaceId, false, [one, two]));
            await using var db = fixture.Factory.CreateDbContext();
            Assert.All(await db.Set<WorkspaceAdmissionRequest>().ToListAsync(),
                row => Assert.Equal(WorkspaceAdmissionRequestStatus.Rejected, row.Status));
        });

    [Fact]
    public void RejectsInvalidBatchShapeBeforeAnyStoreOperation()
    {
        var linkId = Guid.NewGuid();
        var item = new WorkspaceAdmissionReviewItem(linkId, Guid.NewGuid(), 1, 2);
        Assert.False(WorkspaceAdmissionReviewBatch.IsValid(null));
        Assert.False(WorkspaceAdmissionReviewBatch.IsValid([]));
        Assert.False(WorkspaceAdmissionReviewBatch.IsValid([item, null]));
        Assert.False(WorkspaceAdmissionReviewBatch.IsValid([item, item]));
        Assert.False(WorkspaceAdmissionReviewBatch.IsValid([item with { RequestId = Guid.Empty }]));
        Assert.False(WorkspaceAdmissionReviewBatch.IsValid([item with { ExpectedRequestVersionNo = 0 }]));
        Assert.False(WorkspaceAdmissionReviewBatch.IsValid([item, item with { RequestId = Guid.NewGuid(), ExpectedLinkVersionNo = 3 }]));
        var fifty = Enumerable.Range(0, 50).Select(_ => item with { RequestId = Guid.NewGuid() }).ToArray();
        Assert.True(WorkspaceAdmissionReviewBatch.IsValid(fifty));
        Assert.False(WorkspaceAdmissionReviewBatch.IsValid([.. fifty, item]));
    }

    private static Task WithFixtureAsync(Func<Fixture, Task> scenario) =>
        PostgreSqlMigrationTestDatabase.WithTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async connectionString =>
            {
                var fixture = new Fixture(connectionString);
                await using (var db = fixture.Factory.CreateDbContext())
                    await db.Database.EnsureCreatedAsync();
                await scenario(fixture);
            });

    private static Task<long> CountCredentialsAsync(Fixture fixture) =>
        PostgreSqlMigrationTestDatabase.ScalarAsync<long>(fixture.Factory.ConnectionString,
            "SELECT count(*) FROM workspace_admission_credentials");

    private sealed class Fixture
    {
        public Guid TenantId { get; } = Guid.NewGuid();
        public Guid WorkspaceId { get; } = Guid.NewGuid();
        public AdmissionFactory Factory { get; }
        public MutableClock Clock { get; } = new();
        public WorkspaceAdmissionCredentials Credentials { get; } = new(new Sha256TokenHasher());
        public SyntheticAuthority Authority { get; }
        private readonly PostgreSqlWorkspaceAdmissionCommands<AdmissionContext> _store;

        public Fixture(string connectionString)
        {
            Factory = new AdmissionFactory(connectionString);
            Authority = new SyntheticAuthority(TenantId, WorkspaceId);
            _store = new PostgreSqlWorkspaceAdmissionCommands<AdmissionContext>(Factory, Clock, Authority, new SyntheticReviewEffects());
        }

        public ActorContext Manager() => Actor(verified: true, role: WorkspaceRole.Admin, tenantId: TenantId);

        public ActorContext Applicant(bool verified = true, Guid? tenantId = null) =>
            Actor(verified, null, tenantId ?? TenantId);

        private ActorContext Actor(bool verified, WorkspaceRole? role, Guid tenantId)
        {
            var actor = new ActorContext(tenantId);
            Authority.Add(actor, verified, role);
            return actor;
        }

        public WorkspaceAdmissionCommands Commands(ActorContext actor) =>
            new(actor, actor, Credentials, _store);
    }

    private sealed class ActorContext(Guid tenantId) : ICurrentUser, ICurrentTenant
    {
        public Guid TenantId { get; } = tenantId;
        public Guid? UserId { get; } = Guid.NewGuid();
        public Guid? SessionId { get; set; } = Guid.NewGuid();
        public bool IsAuthenticated { get; set; } = true;
        public bool IsAvailable => true;
        public bool IsPlatformScope => false;
        public string? TenantSlug => null;
        public string? Email => null;
        public SystemRole? SystemRole => null;
    }

    private sealed class SyntheticAuthority(Guid tenantId, Guid workspaceId) :
        IWorkspaceAdmissionTransactionAuthority<AdmissionContext>
    {
        private readonly Dictionary<Guid, WorkspaceAdmissionAuthoritySnapshot> _facts = new();
        private int _reads;

        public int Reads => Volatile.Read(ref _reads);
        public Func<WorkspaceAdmissionAuthoritySnapshot, WorkspaceAdmissionAuthoritySnapshot>? Transform { get; set; }
        public Guid? IneligibleApplicantId { get; set; }

        public void Add(ActorContext actor, bool verified, WorkspaceRole? role)
        {
            _facts.Add(actor.UserId!.Value, new WorkspaceAdmissionAuthoritySnapshot(
                actor.TenantId, workspaceId, actor.UserId.Value, actor.SessionId!.Value,
                true, true, true, true, true, verified,
                role.HasValue ? MembershipStatus.Active : null, role));
        }

        public Task<bool> PrepareApprovalLocksAsync(AdmissionContext db, WorkspaceAdmissionActor actor,
            WorkspaceAdmissionScope scope, IReadOnlyList<Guid> applicantUserIds, CancellationToken cancellationToken)
        {
            Assert.NotNull(db.Database.CurrentTransaction);
            return Task.FromResult(actor.TenantId == tenantId && scope.TenantId == tenantId &&
                scope.WorkspaceId == workspaceId && applicantUserIds.Count > 0);
        }

        public Task<WorkspaceAdmissionAuthoritySnapshot?> ReadLockedAsync(AdmissionContext db,
            WorkspaceAdmissionActor actor, Guid requestedWorkspaceId, CancellationToken cancellationToken)
        {
            Assert.NotNull(db.Database.CurrentTransaction);
            Interlocked.Increment(ref _reads);
            if (actor.TenantId != tenantId || requestedWorkspaceId != workspaceId ||
                !_facts.TryGetValue(actor.UserId, out var facts))
                return Task.FromResult<WorkspaceAdmissionAuthoritySnapshot?>(null);

            return Task.FromResult<WorkspaceAdmissionAuthoritySnapshot?>(Transform?.Invoke(facts) ?? facts);
        }

        public Task<WorkspaceAdmissionApplicantSnapshot?> ReadApplicantLockedAsync(AdmissionContext db,
            WorkspaceAdmissionScope scope, Guid applicantUserId, CancellationToken cancellationToken)
        {
            Assert.NotNull(db.Database.CurrentTransaction);
            if (scope.TenantId != tenantId || scope.WorkspaceId != workspaceId ||
                !_facts.TryGetValue(applicantUserId, out var facts) || facts.TenantId != tenantId)
                return Task.FromResult<WorkspaceAdmissionApplicantSnapshot?>(null);

            return Task.FromResult<WorkspaceAdmissionApplicantSnapshot?>(new WorkspaceAdmissionApplicantSnapshot(
                scope.TenantId, scope.WorkspaceId, applicantUserId, facts.ActiveAccount, facts.ActiveTenantIdentity,
                facts.VerifiedIdentity && IneligibleApplicantId != applicantUserId, facts.WorkspaceMembershipStatus.HasValue));
        }
    }

    // These prior isolated provider tests qualify decisions, not membership.
    // The full AppDbContext tests exercise the actual required effects adapter.
    private sealed class SyntheticReviewEffects : IWorkspaceAdmissionReviewEffects<AdmissionContext>
    {
        public Task<bool> StageAsync(AdmissionContext db, WorkspaceAdmissionActor actor, WorkspaceAdmissionScope scope,
            IReadOnlyList<WorkspaceAdmissionRequest> reviewedRequests, bool approve, CancellationToken cancellationToken)
        {
            Assert.NotNull(db.Database.CurrentTransaction);
            Assert.All(reviewedRequests, request =>
            {
                Assert.Equal(scope, request.Scope);
                Assert.Equal(actor.UserId, request.ReviewedByUserId);
                Assert.Equal(approve ? WorkspaceAdmissionRequestStatus.Approved :
                    WorkspaceAdmissionRequestStatus.Rejected, request.Status);
            });
            return Task.FromResult(true);
        }
    }

    private sealed class MutableClock : IClock
    {
        public DateTimeOffset UtcNow { get; set; } = Now;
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
}
