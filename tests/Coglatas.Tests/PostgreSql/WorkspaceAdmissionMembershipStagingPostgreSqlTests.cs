using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Common.Tenancy;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Infrastructure.MembershipAdmission;
using Coglatas.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace Coglatas.Tests.PostgreSql;

[Collection("PostgreSqlTaskV1")]
public sealed class WorkspaceAdmissionMembershipStagingPostgreSqlTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 14, 0, 0, 0, TimeSpan.Zero);

    [PostgreSqlFact]
    public Task CanonicalMembershipAuditAndOutboxFollowCallerCommitAndRollback() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async connectionString =>
            {
                var fixture = await SeedAsync(connectionString);
                foreach (var commit in new[] { false, true })
                {
                    var tenant = TenantContext(fixture.TenantId);
                    var actor = new FixedActor(fixture.ManagerId, fixture.SessionId);
                    await using (var db = Open(connectionString, tenant))
                    {
                        await using var transaction = await db.Database.BeginTransactionAsync();
                        var stager = new WorkspaceAdmissionMembershipStager(db, tenant, actor, new FixedClock(Now));
                        Assert.True(await stager.StageAsync(fixture.TenantId, fixture.WorkspaceId, fixture.Intents));
                        Assert.Same(transaction, db.Database.CurrentTransaction);

                        var members = db.ChangeTracker.Entries<WorkspaceMember>()
                            .Where(entry => entry.State == EntityState.Added).Select(entry => entry.Entity).ToList();
                        Assert.Equal(2, members.Count);
                        Assert.All(members, member =>
                        {
                            Assert.Equal(fixture.TenantId, member.TenantId);
                            Assert.Equal(fixture.WorkspaceId, member.WorkspaceId);
                            Assert.Equal(WorkspaceRole.Member, member.Role);
                            Assert.Equal(MembershipStatus.Active, member.Status);
                        });
                        Assert.Equal(2, db.ChangeTracker.Entries<ConversationMember>()
                            .Count(entry => entry.State == EntityState.Added));
                        Assert.Equal(2, db.ChangeTracker.Entries<AuditLog>()
                            .Count(entry => entry.State == EntityState.Added));
                        Assert.Equal(4, db.ChangeTracker.Entries<OutboxEvent>()
                            .Count(entry => entry.State == EntityState.Added));

                        // The stager must not save, even within the caller's transaction.
                        Assert.Equal(0, await db.WorkspaceMembers.AsNoTracking().CountAsync(member =>
                            member.WorkspaceId == fixture.WorkspaceId && member.UserId != fixture.ManagerId));
                        await AssertNoEffectsAsync(connectionString, fixture);
                        await db.SaveChangesAsync();
                        await AssertNoEffectsAsync(connectionString, fixture);

                        if (commit)
                            await transaction.CommitAsync();
                        else
                            await transaction.RollbackAsync();
                    }

                    if (commit)
                        await AssertCommittedEffectsAsync(connectionString, fixture);
                    else
                        await AssertNoEffectsAsync(connectionString, fixture);
                }
            });

    [PostgreSqlFact]
    public Task InvalidScopeSessionOrSelectionIsDeniedBeforeStagingAnything() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async connectionString =>
            {
                var fixture = await SeedAsync(connectionString);
                var tenant = TenantContext(fixture.TenantId);
                var actor = new FixedActor(fixture.ManagerId, fixture.SessionId);
                await using var db = Open(connectionString, tenant);
                var stager = new WorkspaceAdmissionMembershipStager(db, tenant, actor, new FixedClock(Now));
                Assert.False(await stager.StageAsync(fixture.TenantId, fixture.WorkspaceId, fixture.Intents));
                await using var transaction = await db.Database.BeginTransactionAsync();

                Assert.False(await stager.StageAsync(Guid.NewGuid(), fixture.WorkspaceId, fixture.Intents));
                Assert.False(await stager.StageAsync(fixture.TenantId, Guid.NewGuid(), fixture.Intents));
                Assert.False(await stager.StageAsync(fixture.TenantId, fixture.WorkspaceId, []));
                Assert.False(await stager.StageAsync(fixture.TenantId, fixture.WorkspaceId,
                    [fixture.Intents[0], null]));
                Assert.False(await stager.StageAsync(fixture.TenantId, fixture.WorkspaceId,
                    [fixture.Intents[0], fixture.Intents[0]]));
                Assert.False(await stager.StageAsync(fixture.TenantId, fixture.WorkspaceId,
                    [fixture.Intents[0], new(Guid.NewGuid(), fixture.Intents[0].ApplicantUserId)]));
                Assert.False(await stager.StageAsync(fixture.TenantId, fixture.WorkspaceId,
                    [new(Guid.NewGuid(), fixture.ManagerId)]));
                Assert.False(await stager.StageAsync(fixture.TenantId, fixture.WorkspaceId,
                    [fixture.Intents[0], new(Guid.NewGuid(), Guid.NewGuid())]));

                var missingSession = new WorkspaceAdmissionMembershipStager(db, tenant,
                    new FixedActor(fixture.ManagerId, Guid.NewGuid()), new FixedClock(Now));
                Assert.False(await missingSession.StageAsync(fixture.TenantId, fixture.WorkspaceId, fixture.Intents));

                var staleSession = new WorkspaceAdmissionMembershipStager(db, tenant, actor, new FixedClock(Now.AddDays(2)));
                Assert.False(await staleSession.StageAsync(fixture.TenantId, fixture.WorkspaceId, fixture.Intents));
                Assert.Empty(db.ChangeTracker.Entries().Where(entry => entry.State == EntityState.Added));
                await transaction.RollbackAsync();
                await AssertNoEffectsAsync(connectionString, fixture);
            });

    [PostgreSqlFact]
    public Task ExistingInactiveWorkspaceOrHistoricGeneralMembershipIsNotRestored() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async connectionString =>
            {
                var fixture = await SeedAsync(connectionString);
                await using (var setup = PostgreSqlMigrationTestDatabase.CreatePlatformContext(connectionString))
                {
                    setup.WorkspaceMembers.Add(new WorkspaceMember
                    {
                        TenantId = fixture.TenantId,
                        WorkspaceId = fixture.WorkspaceId,
                        UserId = fixture.Intents[0].ApplicantUserId,
                        Role = WorkspaceRole.Admin,
                        Status = MembershipStatus.Suspended
                    });
                    setup.ConversationMembers.Add(new ConversationMember
                    {
                        TenantId = fixture.TenantId,
                        ConversationId = fixture.GeneralId,
                        UserId = fixture.Intents[1].ApplicantUserId,
                        Role = ConversationMemberRole.Admin,
                        CanRead = false,
                        CanPost = false,
                        CanManageMembers = false,
                        CanCreateThread = false,
                        JoinedAt = Now.AddDays(-1),
                        RemovedAt = Now
                    });
                    await setup.SaveChangesAsync();
                }

                var tenant = TenantContext(fixture.TenantId);
                await using (var db = Open(connectionString, tenant))
                {
                    await using var transaction = await db.Database.BeginTransactionAsync();
                    var stager = new WorkspaceAdmissionMembershipStager(db, tenant,
                        new FixedActor(fixture.ManagerId, fixture.SessionId), new FixedClock(Now));
                    Assert.False(await stager.StageAsync(fixture.TenantId, fixture.WorkspaceId, [fixture.Intents[0]]));
                    Assert.False(await stager.StageAsync(fixture.TenantId, fixture.WorkspaceId, [fixture.Intents[1]]));
                    Assert.Empty(db.ChangeTracker.Entries().Where(entry => entry.State == EntityState.Added));
                    await transaction.RollbackAsync();
                }

                await using var observer = PostgreSqlMigrationTestDatabase.CreatePlatformContext(connectionString);
                var member = await observer.WorkspaceMembers.SingleAsync(row =>
                    row.WorkspaceId == fixture.WorkspaceId && row.UserId == fixture.Intents[0].ApplicantUserId);
                Assert.Equal(WorkspaceRole.Admin, member.Role);
                Assert.Equal(MembershipStatus.Suspended, member.Status);
                var participant = await observer.ConversationMembers.SingleAsync(row =>
                    row.ConversationId == fixture.GeneralId && row.UserId == fixture.Intents[1].ApplicantUserId);
                Assert.Equal(ConversationMemberRole.Admin, participant.Role);
                Assert.Equal(Now, participant.RemovedAt);
                Assert.False(participant.CanManageMembers);
                Assert.Empty(await observer.AuditLogs.Where(row => row.TenantId == fixture.TenantId).ToListAsync());
                Assert.Empty(await observer.OutboxEvents.Where(row => row.TenantId == fixture.TenantId).ToListAsync());
            });

    [PostgreSqlFact]
    public Task DatabaseFailureDuringRequiredAuditSaveRollsBackAllMembershipEffects() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async connectionString =>
            {
                var fixture = await SeedAsync(connectionString);
                await PostgreSqlMigrationTestDatabase.ExecuteAsync(connectionString, """
                    ALTER TABLE audit_logs ADD CONSTRAINT ck_admission_staging_test_audit CHECK (false) NOT VALID
                    """);
                var tenant = TenantContext(fixture.TenantId);
                await using (var db = Open(connectionString, tenant))
                {
                    await using var transaction = await db.Database.BeginTransactionAsync();
                    var stager = new WorkspaceAdmissionMembershipStager(db, tenant,
                        new FixedActor(fixture.ManagerId, fixture.SessionId), new FixedClock(Now));
                    Assert.True(await stager.StageAsync(fixture.TenantId, fixture.WorkspaceId, fixture.Intents));
                    var failure = await Assert.ThrowsAsync<DbUpdateException>(() => db.SaveChangesAsync());
                    var provider = Assert.IsType<PostgresException>(failure.InnerException);
                    Assert.Equal(PostgresErrorCodes.CheckViolation, provider.SqlState);
                    Assert.Equal("ck_admission_staging_test_audit", provider.ConstraintName);
                    await transaction.RollbackAsync();
                }
                await AssertNoEffectsAsync(connectionString, fixture);
            });

    private static async Task<Fixture> SeedAsync(string connectionString)
    {
        await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(connectionString);
        var tenant = new Tenant(Guid.NewGuid())
        {
            Name = "Synthetic admission tenant",
            DisplayName = "Synthetic admission tenant",
            Slug = "admission-membership",
            Status = TenantStatus.Active
        };
        var manager = User("manager");
        var first = User("first");
        var second = User("second");
        db.Tenants.Add(tenant);
        db.Users.AddRange(manager, first, second);
        var workspace = new Workspace
        {
            TenantId = tenant.Id, Name = "Synthetic Workspace", Slug = "admission-workspace",
            Status = WorkspaceStatus.Active, CreatedByUserId = manager.Id
        };
        db.Workspaces.Add(workspace);
        foreach (var user in new[] { manager, first, second })
            db.TenantUsers.Add(new TenantUser
            {
                TenantId = tenant.Id, UserId = user.Id, Role = TenantUserRole.Member,
                Status = TenantUserStatus.Active, JoinedAt = Now
            });
        db.WorkspaceMembers.Add(new WorkspaceMember
        {
            TenantId = tenant.Id, WorkspaceId = workspace.Id, UserId = manager.Id,
            Role = WorkspaceRole.Owner, Status = MembershipStatus.Active, JoinedAt = Now
        });
        var general = new Conversation
        {
            TenantId = tenant.Id, WorkspaceId = workspace.Id, CreatedByUserId = manager.Id,
            Type = ConversationType.WorkspaceChannel, DefaultKind = ConversationDefaultKind.WorkspaceGeneral,
            Visibility = ConversationVisibility.PublicWithinScope, Title = "general"
        };
        db.Conversations.Add(general);
        var session = new Session
        {
            UserId = manager.Id, AccountGeneration = manager.SessionGeneration,
            SessionKeyHash = new string('A', 64), ExpiresAt = Now.AddDays(1)
        };
        db.Sessions.Add(session);
        await db.SaveChangesAsync();
        return new Fixture(tenant.Id, workspace.Id, manager.Id, session.Id, general.Id,
            [new(Guid.NewGuid(), first.Id), new(Guid.NewGuid(), second.Id)]);
    }

    private static User User(string suffix) => new()
    {
        DisplayName = "Synthetic " + suffix,
        Email = suffix + "@example.invalid",
        NormalizedEmail = (suffix + "@example.invalid").ToUpperInvariant(),
        SessionGeneration = Guid.NewGuid(),
        Status = UserStatus.Active
    };

    private static CurrentTenantService TenantContext(Guid tenantId)
    {
        var tenant = new CurrentTenantService();
        tenant.SetTenant(tenantId, "admission-membership");
        return tenant;
    }

    private static AppDbContext Open(string connectionString, ICurrentTenant tenant) =>
        new(new DbContextOptionsBuilder<AppDbContext>().UseNpgsql(connectionString).Options, tenant);

    private static async Task AssertNoEffectsAsync(string connectionString, Fixture fixture)
    {
        await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(connectionString);
        Assert.Equal(0, await db.WorkspaceMembers.CountAsync(member =>
            member.WorkspaceId == fixture.WorkspaceId && member.UserId != fixture.ManagerId));
        Assert.Equal(0, await db.ConversationMembers.CountAsync(member => member.ConversationId == fixture.GeneralId));
        Assert.Equal(0, await db.AuditLogs.CountAsync(row => row.TenantId == fixture.TenantId));
        Assert.Equal(0, await db.OutboxEvents.CountAsync(row => row.TenantId == fixture.TenantId));
    }

    private static async Task AssertCommittedEffectsAsync(string connectionString, Fixture fixture)
    {
        await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(connectionString);
        var ids = fixture.Intents.Select(item => item.ApplicantUserId).Order().ToArray();
        var members = await db.WorkspaceMembers.AsNoTracking().Where(member =>
            member.TenantId == fixture.TenantId && member.WorkspaceId == fixture.WorkspaceId &&
            member.UserId != fixture.ManagerId).ToListAsync();
        Assert.Equal(ids, members.Select(member => member.UserId).Order().ToArray());
        Assert.All(members, member =>
        {
            Assert.Equal(WorkspaceRole.Member, member.Role);
            Assert.Equal(MembershipStatus.Active, member.Status);
            Assert.Equal(Now, member.JoinedAt);
        });
        var participants = await db.ConversationMembers.AsNoTracking()
            .Where(member => member.ConversationId == fixture.GeneralId).ToListAsync();
        Assert.Equal(ids, participants.Select(member => member.UserId).Order().ToArray());
        Assert.All(participants, member =>
        {
            Assert.Equal(ConversationMemberRole.Member, member.Role);
            Assert.True(member.CanRead);
            Assert.True(member.CanPost);
            Assert.True(member.CanCreateThread);
            Assert.False(member.CanManageMembers);
        });
        var audits = await db.AuditLogs.AsNoTracking().Where(row => row.TenantId == fixture.TenantId).ToListAsync();
        Assert.Equal(2, audits.Count);
        Assert.All(audits, audit =>
        {
            Assert.Equal(WorkspaceAdmissionMembershipStager.RequiredAuditAction, audit.Action);
            Assert.Equal(fixture.ManagerId, audit.ActorUserId);
            Assert.Equal(fixture.WorkspaceId, audit.WorkspaceId);
            Assert.NotNull(audit.MetadataJson);
        });
        var events = await db.OutboxEvents.AsNoTracking().Where(row => row.TenantId == fixture.TenantId).ToListAsync();
        Assert.Equal(4, events.Count);
        Assert.All(events, item => Assert.Equal("Security.AuthorizationStateChanged.v1", item.EventType));
        foreach (var id in ids)
            Assert.Equal(2, events.Count(item => item.AggregateId == id));
        Assert.Equal(3, await db.TenantUsers.CountAsync(row => row.TenantId == fixture.TenantId));
        Assert.Equal(1, await db.Sessions.CountAsync(row => row.UserId == fixture.ManagerId));
    }

    private sealed record Fixture(Guid TenantId, Guid WorkspaceId, Guid ManagerId, Guid SessionId,
        Guid GeneralId, IReadOnlyList<WorkspaceAdmissionMembershipIntent> Intents);
    private sealed record FixedClock(DateTimeOffset UtcNow) : IClock;
    private sealed record FixedActor(Guid ActorId, Guid ActorSessionId) : ICurrentUser
    {
        public Guid? UserId => ActorId;
        public Guid? SessionId => ActorSessionId;
        public string? Email => null;
        public SystemRole? SystemRole => null;
        public bool IsAuthenticated => true;
    }
}
