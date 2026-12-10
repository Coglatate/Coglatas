using Coglatas.Application.Auth;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Common.Tenancy;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Infrastructure.Audit;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Infrastructure.Security;
using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace Coglatas.Tests.PostgreSql;

[Trait("Category", "PostgreSQLIntegration")]
public sealed partial class FederatedIdentityPostgreSqlTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 8, 0, 0, 0, TimeSpan.Zero);
    private const string InviteEmail = "federated-user@example.test";
    private const string Token = "synthetic-invite-one";
    private const string SecondToken = "synthetic-invite-two";
    private const string Subject = "synthetic-subject";

    [PostgreSqlFact]
    public Task ConcurrentFirstUseOfSameSubjectCommitsOneAccountAndSession() =>
        WithDatabase(async database =>
        {
            var graph = await SeedAsync(database);
            var identity = Identity(graph);
            await using var first = CreateScope(database, graph.Tenant);
            await using var second = CreateScope(database, graph.Tenant);

            var results = await Task.WhenAll(
                first.Service.SignInFederatedAsync(identity, Token),
                second.Service.SignInFederatedAsync(identity, Token)).WaitAsync(TimeSpan.FromSeconds(30));
            var success = Assert.Single(results, item => item.IsSuccess);
            Assert.Single(results, item => !item.IsSuccess);
            var userId = success.Value!.UserId;

            await AssertCommittedAsync(database, graph, userId);
            await using var returning = CreateScope(database, graph.Tenant);
            var result = await returning.Service.SignInFederatedAsync(identity with { Email = "renamed@example.test" });
            Assert.True(result.IsSuccess, result.Error);
            Assert.Equal(userId, result.Value!.UserId);

            await using var verify = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            Assert.Equal(2, await verify.Sessions.CountAsync(session => session.UserId == userId));
            Assert.Equal(InviteEmail, (await verify.Users.SingleAsync(user => user.Id == userId)).Email);
            Assert.Equal(1L, await CountLinksAsync(database));
        });

    [PostgreSqlFact]
    public Task DifferentSubjectsCompetingForSameEmailNeverLinkToEachOther() =>
        WithDatabase(async database =>
        {
            var graph = await SeedAsync(database, twoInvites: true);
            await using var first = CreateScope(database, graph.Tenant);
            await using var second = CreateScope(database, graph.Tenant);
            var results = await Task.WhenAll(
                first.Service.SignInFederatedAsync(Identity(graph), Token),
                second.Service.SignInFederatedAsync(Identity(graph) with { Subject = "other-subject" }, SecondToken))
                .WaitAsync(TimeSpan.FromSeconds(30));

            var success = Assert.Single(results, item => item.IsSuccess);
            var denial = Assert.Single(results, item => !item.IsSuccess);
            Assert.Equal("External sign-in is unavailable.", denial.Error);
            await using var verify = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            Assert.Equal(1, await verify.Users.CountAsync(user => user.NormalizedEmail == InviteEmail.ToUpperInvariant()));
            Assert.Equal(1, await verify.Invites.CountAsync(invite => invite.AcceptedAt != null));
            Assert.Equal(1, await verify.Sessions.CountAsync(session => session.UserId == success.Value!.UserId));
            Assert.Equal(1L, await CountLinksAsync(database));
            Assert.Equal(success.Value!.UserId, await PostgreSqlMigrationTestDatabase.ScalarAsync<Guid>(
                database, """SELECT "UserId" FROM federated_identity_links"""));
        });

    [PostgreSqlFact]
    public Task FailedSessionWriteRollsBackUserLinkMembershipAndInvite() =>
        WithDatabase(async database =>
        {
            var graph = await SeedAsync(database);
            await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                CREATE FUNCTION reject_synthetic_federated_session() RETURNS trigger AS $$
                BEGIN RAISE EXCEPTION 'Synthetic session persistence failure'; END;
                $$ LANGUAGE plpgsql;
                CREATE TRIGGER reject_synthetic_federated_session BEFORE INSERT ON sessions
                FOR EACH ROW EXECUTE FUNCTION reject_synthetic_federated_session();
                """);

            await using (var scope = CreateScope(database, graph.Tenant))
                await Assert.ThrowsAsync<DbUpdateException>(() =>
                    scope.Service.SignInFederatedAsync(Identity(graph), Token));

            await using var verify = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            Assert.False(await verify.Users.AnyAsync(user => user.NormalizedEmail == InviteEmail.ToUpperInvariant()));
            Assert.Empty(await verify.Sessions.ToListAsync());
            Assert.Empty(await verify.TenantUsers.ToListAsync());
            Assert.Empty(await verify.WorkspaceMembers.ToListAsync());
            Assert.Null((await verify.Invites.SingleAsync(invite => invite.Id == graph.Invite.Id)).AcceptedAt);
            Assert.Equal(0L, await CountLinksAsync(database));

            await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                DROP TRIGGER reject_synthetic_federated_session ON sessions;
                DROP FUNCTION reject_synthetic_federated_session();
                """);
            await using var retry = CreateScope(database, graph.Tenant);
            var result = await retry.Service.SignInFederatedAsync(Identity(graph), Token);
            Assert.True(result.IsSuccess, result.Error);
            await AssertCommittedAsync(database, graph, result.Value!.UserId);
        });

    [PostgreSqlFact]
    public Task DisabledConnectionAndSuspendedMembershipDenyReturningSignIn() =>
        WithDatabase(async database =>
        {
            var graph = await SeedAsync(database);
            var identity = Identity(graph);
            await using (var first = CreateScope(database, graph.Tenant))
                Assert.True((await first.Service.SignInFederatedAsync(identity, Token)).IsSuccess);

            await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                UPDATE federated_identity_connections SET "Enabled"=false WHERE "Id"=@id
                """, ("id", graph.ConnectionId));
            await using (var disabled = CreateScope(database, graph.Tenant))
                Assert.False((await disabled.Service.SignInFederatedAsync(identity)).IsSuccess);

            await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                UPDATE federated_identity_connections SET "Enabled"=true WHERE "Id"=@id
                """, ("id", graph.ConnectionId));
            var currentRevision = await ReadRevisionAsync(database, graph.ConnectionId);
            Assert.NotEqual(graph.Revision, currentRevision);
            identity = identity with { ConnectionRevision = currentRevision };
            await using var admin = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            await using var transaction = await admin.Database.BeginTransactionAsync();
            var membership = await admin.TenantUsers.SingleAsync();
            membership.Status = TenantUserStatus.Suspended;
            await admin.SaveChangesAsync();

            await using var returning = CreateScope(database, graph.Tenant);
            var login = returning.Service.SignInFederatedAsync(identity);
            var beforeCommit = await Task.WhenAny(login, Task.Delay(TimeSpan.FromMilliseconds(500)));
            Assert.NotSame(login, beforeCommit);
            await transaction.CommitAsync();

            Assert.False((await login.WaitAsync(TimeSpan.FromSeconds(15))).IsSuccess);
            await using var verify = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            Assert.Single(await verify.Sessions.ToListAsync());
            Assert.Equal(TenantUserStatus.Suspended, (await verify.TenantUsers.SingleAsync()).Status);
        });

    [PostgreSqlFact]
    public Task LinkOwnershipIsImmutableAndRepositoryRequiresTransaction() =>
        WithDatabase(async database =>
        {
            var graph = await SeedAsync(database);
            var identity = Identity(graph);
            await using (var scope = CreateScope(database, graph.Tenant))
            {
                var repository = new FederatedIdentityRepository(scope.Context);
                await Assert.ThrowsAsync<InvalidOperationException>(() =>
                    repository.GetConnectionForUpdateAsync(graph.ConnectionId));
                Assert.True((await scope.Service.SignInFederatedAsync(identity, Token)).IsSuccess);
            }

            var error = await Assert.ThrowsAsync<PostgresException>(() =>
                PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                    UPDATE federated_identity_links SET "UserId"=@userId
                    """, ("userId", graph.Inviter.Id)));
            Assert.Equal(PostgresErrorCodes.CheckViolation, error.SqlState);
            var deletion = await Assert.ThrowsAsync<PostgresException>(() =>
                PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """DELETE FROM federated_identity_links"""));
            Assert.Equal(PostgresErrorCodes.CheckViolation, deletion.SqlState);

            await using var verify = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var repositoryWithTransaction = new FederatedIdentityRepository(verify);
            await using var transaction = await verify.Database.BeginTransactionAsync();
            var key = new FederatedIdentityKey(FederatedIdentityAdmission.GoogleIssuer, Subject);
            Assert.NotNull(await repositoryWithTransaction.GetLinkForUpdateAsync(key));
            Assert.Null(await repositoryWithTransaction.GetLinkForUpdateAsync(key with { Subject = Subject.ToUpperInvariant() }));
            await transaction.RollbackAsync();
        });

    [PostgreSqlFact]
    public Task ConnectionRevisionRotationRejectsOldChallengeAndSessionsWithoutDisruptingLocalLogin() =>
        WithDatabase(async database =>
        {
            var graph = await SeedAsync(database);
            var identity = Identity(graph);
            Guid userId;
            Guid sessionId;
            Guid localSessionId;
            await using (var first = CreateScope(database, graph.Tenant))
            {
                var result = await first.Service.SignInFederatedAsync(identity, Token);
                Assert.True(result.IsSuccess, result.Error);
                userId = result.Value!.UserId;
                sessionId = result.Value.SessionId;
                var local = await first.Service.LoginAsync(new LoginRequest(graph.Inviter.Email, "SyntheticInviterPassword123"));
                Assert.True(local.IsSuccess, local.Error);
                localSessionId = local.Value!.SessionId;
            }

            await using (var check = CreateScope(database, graph.Tenant))
            {
                Assert.True((await check.Sessions.ValidateSessionAsync(userId, sessionId, null, false)).IsValid);
                Assert.False((await check.WithoutFederation.ValidateSessionAsync(userId, sessionId, null, false)).IsValid);
                Assert.True((await check.Sessions.ValidateSessionAsync(graph.Inviter.Id, localSessionId, null, false)).IsValid);
            }

            await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                UPDATE federated_identity_connections SET "Enabled"=false WHERE "Id"=@id
                """, ("id", graph.ConnectionId));
            await using (var disabled = CreateScope(database, graph.Tenant))
            {
                Assert.False((await disabled.Sessions.ValidateSessionAsync(userId, sessionId, null, false)).IsValid);
            }
            await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                UPDATE federated_identity_connections SET "Enabled"=true WHERE "Id"=@id
                """, ("id", graph.ConnectionId));
            var revision = await ReadRevisionAsync(database, graph.ConnectionId);
            Assert.NotEqual(identity.ConnectionRevision, revision);

            await using var enabled = CreateScope(database, graph.Tenant);
            Assert.False((await enabled.Service.SignInFederatedAsync(identity)).IsSuccess);
            Assert.False((await enabled.Sessions.ValidateSessionAsync(userId, sessionId, null, false)).IsValid);
            Assert.True((await enabled.Sessions.ValidateSessionAsync(graph.Inviter.Id, localSessionId, null, false)).IsValid);
            var refreshed = await enabled.Service.SignInFederatedAsync(identity with { ConnectionRevision = revision });
            Assert.True(refreshed.IsSuccess, refreshed.Error);
            Assert.Equal(userId, refreshed.Value!.UserId);
            Assert.True((await enabled.Sessions.ValidateSessionAsync(userId, refreshed.Value.SessionId, null, false)).IsValid);
        });

    [PostgreSqlFact]
    public Task MembershipSuspensionPermanentlyRevokesFederatedSessionEvenAfterReactivation() =>
        WithDatabase(async database =>
        {
            var graph = await SeedAsync(database);
            var identity = Identity(graph);
            Guid userId;
            Guid sessionId;
            await using (var first = CreateScope(database, graph.Tenant))
            {
                var result = await first.Service.SignInFederatedAsync(identity, Token);
                Assert.True(result.IsSuccess, result.Error);
                userId = result.Value!.UserId;
                sessionId = result.Value.SessionId;
            }

            await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                UPDATE tenant_users SET "Status"='Suspended'
                WHERE "TenantId"=@tenant AND "UserId"=@user
                """, ("tenant", graph.Tenant.Id), ("user", userId));
            await using (var suspended = CreateScope(database, graph.Tenant))
            {
                Assert.False((await suspended.Sessions.ValidateSessionAsync(userId, sessionId, null, false)).IsValid);
                var old = await suspended.Context.Sessions.SingleAsync(item => item.Id == sessionId);
                Assert.NotNull(old.RevokedAt);
            }
            await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                UPDATE tenant_users SET "Status"='Active'
                WHERE "TenantId"=@tenant AND "UserId"=@user
                """, ("tenant", graph.Tenant.Id), ("user", userId));

            await using var restored = CreateScope(database, graph.Tenant);
            Assert.False((await restored.Sessions.ValidateSessionAsync(userId, sessionId, null, false)).IsValid);
            var newLogin = await restored.Service.SignInFederatedAsync(identity);
            Assert.True(newLogin.IsSuccess, newLogin.Error);
            Assert.True((await restored.Sessions.ValidateSessionAsync(userId, newLogin.Value!.SessionId, null, false)).IsValid);
        });

    [PostgreSqlFact]
    public Task TenantDeletionAndRestoreCannotReviveExistingFederatedSessions() =>
        WithDatabase(async database =>
        {
            var graph = await SeedAsync(database);
            Guid userId;
            Guid sessionId;
            await using (var first = CreateScope(database, graph.Tenant))
            {
                var result = await first.Service.SignInFederatedAsync(Identity(graph), Token);
                Assert.True(result.IsSuccess, result.Error);
                userId = result.Value!.UserId;
                sessionId = result.Value.SessionId;
            }
            await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                UPDATE tenants SET "DeletedAt"=CURRENT_TIMESTAMP WHERE "Id"=@id
                """, ("id", graph.Tenant.Id));
            await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                UPDATE tenants SET "DeletedAt"=NULL WHERE "Id"=@id
                """, ("id", graph.Tenant.Id));
            await using var restored = CreateScope(database, graph.Tenant);
            Assert.False((await restored.Sessions.ValidateSessionAsync(userId, sessionId, null, false)).IsValid);
            Assert.NotNull((await restored.Context.Sessions.SingleAsync(item => item.Id == sessionId)).RevokedAt);
        });

    [PostgreSqlFact]
    public Task FederatedSessionExpiresWithoutExtendingOnActivityAndCanBeReauthorized() =>
        WithDatabase(async database =>
        {
            var graph = await SeedAsync(database);
            var identity = Identity(graph);
            Guid userId;
            Guid externalSessionId;
            Guid localSessionId;
            await using (var first = CreateScope(database, graph.Tenant))
            {
                var external = await first.Service.SignInFederatedAsync(identity, Token);
                Assert.True(external.IsSuccess, external.Error);
                userId = external.Value!.UserId;
                externalSessionId = external.Value.SessionId;
                Assert.Equal(Now.AddHours(1), external.Value.ExpiresAt);
                var local = await first.Service.LoginAsync(new LoginRequest(graph.Inviter.Email, "SyntheticInviterPassword123"));
                Assert.True(local.IsSuccess, local.Error);
                localSessionId = local.Value!.SessionId;
                Assert.Equal(Now.AddHours(8), local.Value.ExpiresAt);
            }

            await using (var active = CreateScope(database, graph.Tenant, Now.AddMinutes(59)))
            {
                Assert.True((await active.Sessions.ValidateSessionAsync(userId, externalSessionId, null, false)).IsValid);
                var persisted = await active.Context.Sessions.AsNoTracking().SingleAsync(s => s.Id == externalSessionId);
                Assert.Equal(Now.AddHours(1), persisted.ExpiresAt);
            }

            await using (var expired = CreateScope(database, graph.Tenant, Now.AddHours(1)))
            {
                var denied = await expired.Sessions.ValidateSessionAsync(userId, externalSessionId, null, false);
                Assert.False(denied.IsValid);
                Assert.Equal("SessionExpired", denied.FailureReason);
                Assert.True((await expired.Sessions.ValidateSessionAsync(graph.Inviter.Id, localSessionId, null, false)).IsValid);

                var renewed = await expired.Service.SignInFederatedAsync(identity);
                Assert.True(renewed.IsSuccess, renewed.Error);
                Assert.Equal(userId, renewed.Value!.UserId);
                Assert.NotEqual(externalSessionId, renewed.Value.SessionId);
                Assert.Equal(Now.AddHours(2), renewed.Value.ExpiresAt);
                Assert.False((await expired.Sessions.ValidateSessionAsync(userId, externalSessionId, null, false)).IsValid);
                Assert.True((await expired.Sessions.ValidateSessionAsync(userId, renewed.Value.SessionId, null, false)).IsValid);
            }
        });

    [PostgreSqlFact]
    public Task FederationRejectsExternalTransactionsAndPendingWritesWithoutConsumingInvite() =>
        WithDatabase(async database =>
        {
            var graph = await SeedAsync(database);
            var identity = Identity(graph);

            await using (var caller = CreateScope(database, graph.Tenant))
            {
                await using var transaction = await caller.Context.Database.BeginTransactionAsync();
                var denied = await caller.Service.SignInFederatedAsync(identity, Token);
                Assert.False(denied.IsSuccess);
                // The caller retains ownership and can commit its own transaction.
                var inviter = await caller.Context.Users.SingleAsync(user => user.Id == graph.Inviter.Id);
                inviter.DisplayName = "Caller-owned update";
                await caller.Context.SaveChangesAsync();
                await transaction.CommitAsync();
            }

            await using (var ambient = CreateScope(database, graph.Tenant))
            {
                using var transaction = new System.Transactions.TransactionScope(
                    System.Transactions.TransactionScopeAsyncFlowOption.Enabled);
                Assert.False((await ambient.Service.SignInFederatedAsync(identity, Token)).IsSuccess);
                transaction.Complete();
            }

            await using (var pending = CreateScope(database, graph.Tenant))
            {
                var inviter = await pending.Context.Users.SingleAsync(user => user.Id == graph.Inviter.Id);
                Assert.Equal("Caller-owned update", inviter.DisplayName);
                inviter.DisplayName = "Uncommitted caller update";
                Assert.False((await pending.Service.SignInFederatedAsync(identity, Token)).IsSuccess);
                Assert.True(pending.Context.ChangeTracker.HasChanges());
                Assert.Equal("Uncommitted caller update", inviter.DisplayName);
            }

            await using (var verify = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database))
            {
                Assert.Equal("Caller-owned update", (await verify.Users.SingleAsync()).DisplayName);
                Assert.False(await verify.Sessions.AnyAsync());
                Assert.False(await verify.TenantUsers.AnyAsync());
                Assert.False(await verify.WorkspaceMembers.AnyAsync());
                Assert.Equal(0L, await CountLinksAsync(database));
                Assert.Null((await verify.Invites.SingleAsync(invite => invite.Id == graph.Invite.Id)).AcceptedAt);
            }

            await using var retry = CreateScope(database, graph.Tenant);
            var accepted = await retry.Service.SignInFederatedAsync(identity, Token);
            Assert.True(accepted.IsSuccess, accepted.Error);
            await AssertCommittedAsync(database, graph, accepted.Value!.UserId);
        });

    private static Task WithDatabase(Func<string, Task> scenario) =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), scenario);

    private static Task<long> CountLinksAsync(string database) =>
        PostgreSqlMigrationTestDatabase.ScalarAsync<long>(database, "SELECT count(*) FROM federated_identity_links");

    private static Task<Guid> ReadRevisionAsync(string database, Guid connectionId) =>
        PostgreSqlMigrationTestDatabase.ScalarAsync<Guid>(database,
            """SELECT "Revision" FROM federated_identity_connections WHERE "Id"=@id""", ("id", connectionId));

    private static VerifiedOidcIdentity Identity(Graph graph) =>
        new(graph.ConnectionId, FederatedIdentityAdmission.GoogleIssuer, Subject,
            "synthetic-client", null, "example.test", InviteEmail, true, "Synthetic user", graph.Revision);

    private static async Task AssertCommittedAsync(string database, Graph graph, Guid userId)
    {
        await using var verify = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
        var user = await verify.Users.SingleAsync(item => item.Id == userId);
        Assert.Empty(user.PasswordHash);
        Assert.Equal(SystemRole.User, user.SystemRole);
        Assert.Equal(userId, await PostgreSqlMigrationTestDatabase.ScalarAsync<Guid>(database,
            """SELECT "UserId" FROM federated_identity_links"""));
        var membership = await verify.TenantUsers.SingleAsync(item => item.UserId == userId);
        Assert.Equal(graph.Tenant.Id, membership.TenantId);
        Assert.Equal(TenantUserRole.Member, membership.Role);
        Assert.Equal(TenantUserStatus.Active, membership.Status);
        var workspace = await verify.WorkspaceMembers.SingleAsync(item => item.UserId == userId);
        Assert.Equal(graph.Invite.WorkspaceId, workspace.WorkspaceId);
        Assert.Equal(WorkspaceRole.Admin, workspace.Role);
        Assert.Equal(MembershipStatus.Active, workspace.Status);
        var session = await verify.Sessions.SingleAsync(item => item.UserId == userId);
        Assert.Equal(user.SessionGeneration, session.AccountGeneration);
        Assert.Equal(graph.ConnectionId, session.FederatedConnectionId);
        Assert.Equal(graph.Revision, session.FederatedConnectionRevision);
        Assert.Equal(FederatedIdentityAdmission.GoogleIssuer, session.FederatedIssuer);
        Assert.Equal(Subject, session.FederatedSubject);
        Assert.NotNull((await verify.Invites.SingleAsync(item => item.Id == graph.Invite.Id)).AcceptedAt);
    }

    private static async Task<Graph> SeedAsync(string database, bool twoInvites = false, DateTimeOffset? now = null, string? browserInvite = null)
    {
        await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
        var tenant = new Tenant
        {
            Name = "Synthetic federation tenant",
            DisplayName = "Synthetic federation tenant",
            Slug = "federation-" + Guid.NewGuid().ToString("N"),
            Status = TenantStatus.Active
        };
        var inviter = new User
        {
            DisplayName = "Synthetic inviter",
            Email = "inviter@example.test",
            NormalizedEmail = "INVITER@EXAMPLE.TEST",
            PasswordHash = new Pbkdf2PasswordHasher().HashPassword("SyntheticInviterPassword123"),
            Status = UserStatus.Active
        };
        var workspace = new Workspace
        {
            TenantId = tenant.Id,
            Name = "Synthetic workspace",
            Slug = "workspace-" + Guid.NewGuid().ToString("N"),
            Status = WorkspaceStatus.Active,
            CreatedByUserId = inviter.Id
        };
        Invite CreateInvite(string token) => new()
        {
            TenantId = tenant.Id,
            WorkspaceId = workspace.Id,
            Email = InviteEmail,
            NormalizedEmail = InviteEmail.ToUpperInvariant(),
            TokenHash = new Sha256TokenHasher().HashToken(token),
            Role = WorkspaceRole.Admin,
            ExpiresAt = (now ?? Now).AddHours(1),
            InvitedByUserId = inviter.Id
        };
        var invite = CreateInvite(browserInvite ?? Token);
        db.AddRange(tenant, inviter, workspace, invite);
        if (twoInvites) db.Invites.Add(CreateInvite(SecondToken));
        await db.SaveChangesAsync();

        var connectionId = Guid.NewGuid();
        await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
            INSERT INTO federated_identity_connections
                ("Id", "TenantId", "Issuer", "ClientId", "AllowedHostedDomains", "Enabled")
            VALUES (@id, @tenant, @issuer, 'synthetic-client', ARRAY['example.test'], true)
            """, ("id", connectionId), ("tenant", tenant.Id), ("issuer", FederatedIdentityAdmission.GoogleIssuer));
        var revision = await ReadRevisionAsync(database, connectionId);
        return new Graph(tenant, inviter, invite, connectionId, revision);
    }

    private static Scope CreateScope(string database, Tenant tenant, DateTimeOffset? now = null)
    {
        var currentTenant = new CurrentTenantService();
        currentTenant.SetTenant(tenant.Id, tenant.Slug);
        var context = new AppDbContext(new DbContextOptionsBuilder<AppDbContext>().UseNpgsql(database).Options, currentTenant);
        var user = new AnonymousCurrentUser();
        var clock = new FixedClock(now ?? Now);
        var sessions = new SessionRepository(context);
        var tenants = new TenantRepository(context);
        var audit = new DbAuditLogger(context, clock, user, currentTenant);
        var unitOfWork = new EfUnitOfWork(context);
        var federation = new FederatedIdentityRepository(context);
        var sessionService = new UserSessionService(sessions, tenants, audit, clock, unitOfWork, federation);
        var withoutFederation = new UserSessionService(sessions, tenants, audit, clock, unitOfWork);
        var service = new AuthService(new UserRepository(context), new InviteRepository(context), tenants,
            new WorkspaceRepository(context), sessions, sessionService,
            new Pbkdf2PasswordHasher(), new Sha256TokenHasher(), audit,
            user, clock, unitOfWork, new AuthSecurityOptions(), federation);
        return new Scope(context, service, sessionService, withoutFederation);
    }

    private sealed record Graph(Tenant Tenant, User Inviter, Invite Invite, Guid ConnectionId, Guid Revision);

    private sealed record Scope(AppDbContext Context, AuthService Service,
        UserSessionService Sessions, UserSessionService WithoutFederation) : IAsyncDisposable
    {
        public ValueTask DisposeAsync() => Context.DisposeAsync();
    }

    private sealed class FixedClock(DateTimeOffset now) : IClock
    {
        public DateTimeOffset UtcNow => now;
    }

    private sealed class AnonymousCurrentUser : ICurrentUser
    {
        public Guid? UserId => null;
        public Guid? SessionId => null;
        public string? Email => null;
        public SystemRole? SystemRole => null;
        public bool IsAuthenticated => false;
    }
}
