using System.Text.Json;
using Coglatas.Application.Auth;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Common.Tenancy;
using Coglatas.Application.Realtime;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Infrastructure.Audit;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Infrastructure.Security;
using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace Coglatas.Tests.PostgreSql;

[Trait("Category", "PostgreSQLIntegration")]
public sealed class PasswordChangeInvalidationPostgreSqlTests
{
    [PostgreSqlFact]
    public Task WithoutSelectedTenantAllSessionsRotateAndOnlyAccountTenantEventsCommit() =>
        RunAsync(false);

    [PostgreSqlFact]
    public Task FailureOfSecondTenantEventRollsBackEarlierEventCredentialsAndSessions() =>
        RunAsync(true);

    private static Task RunAsync(bool failSecondTenant) =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                var clock = new SystemClock();
                var passwords = new Pbkdf2PasswordHasher();
                var user = new User
                {
                    DisplayName = "Account",
                    Email = "account@example.test",
                    NormalizedEmail = "ACCOUNT@EXAMPLE.TEST",
                    Status = UserStatus.Active,
                    SessionGeneration = Guid.NewGuid(),
                    PasswordHash = passwords.HashPassword("CurrentPassword123")
                };
                var first = new Tenant(Guid.Parse("00000000-0000-0000-0000-000000000001"))
                    { Name = "First", DisplayName = "First", Slug = "first" };
                var second = new Tenant(Guid.Parse("00000000-0000-0000-0000-000000000002"))
                    { Name = "Second", DisplayName = "Second", Slug = "second" };
                var other = new Tenant { Name = "Other", DisplayName = "Other", Slug = "other" };
                var oldSessions = new[] { CreateSession(user), CreateSession(user) };
                await using (var seed = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database))
                {
                    seed.AddRange(user, first, second, other);
                    seed.Sessions.AddRange(oldSessions);
                    foreach (var tenant in new[] { first, second })
                    {
                        seed.TenantUsers.Add(new TenantUser
                        {
                            TenantId = tenant.Id, UserId = user.Id,
                            Status = TenantUserStatus.Active, JoinedAt = clock.UtcNow
                        });
                    }
                    await seed.SaveChangesAsync();
                    if (failSecondTenant)
                    {
                        await seed.Database.ExecuteSqlRawAsync("""
                            ALTER TABLE outbox_events ADD CONSTRAINT test_second_account_event
                            CHECK ("TenantId" <> '00000000-0000-0000-0000-000000000002')
                            """);
                    }
                }

                var scope = new CurrentTenantService();
                if (failSecondTenant)
                {
                    scope.SetTenant(first.Id, first.Slug);
                }
                var options = new DbContextOptionsBuilder<AppDbContext>().UseNpgsql(database).Options;
                await using var context = new AppDbContext(options, scope);
                var actor = new Actor(user.Id, oldSessions[0].Id);
                var sessions = new SessionRepository(context);
                var tenants = new TenantRepository(context);
                var audit = new DbAuditLogger(context, clock, actor, scope);
                var unit = new EfUnitOfWork(context);
                var service = new AuthService(new UserRepository(context), new InviteRepository(context), tenants,
                    new WorkspaceRepository(context), sessions, new UserSessionService(sessions, tenants, audit, clock, unit),
                    passwords, new Sha256TokenHasher(), audit, actor, clock, unit, new AuthSecurityOptions());
                var change = new ChangePasswordRequest("CurrentPassword123", "NextPassword456");
                if (failSecondTenant)
                {
                    var failure = await Assert.ThrowsAsync<DbUpdateException>(() => service.ChangePasswordAsync(change));
                    Assert.Equal("test_second_account_event", Assert.IsType<PostgresException>(failure.InnerException).ConstraintName);
                    Assert.Equal(first.Id, scope.TenantId);
                    Assert.True(scope.IsAvailable);
                }
                else
                {
                    var result = await service.ChangePasswordAsync(change);
                    Assert.True(result.IsSuccess, result.Error);
                    Assert.False(scope.IsAvailable);
                }
                Assert.False(scope.IsPlatformScope);

                await using var verify = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                var account = await verify.Users.SingleAsync(row => row.Id == user.Id);
                var stored = await verify.Sessions.Where(row => row.UserId == user.Id).ToListAsync();
                var events = await verify.OutboxEvents.Where(row => row.AggregateId == user.Id)
                    .OrderBy(row => row.TenantId).ToListAsync();
                if (failSecondTenant)
                {
                    Assert.Empty(events);
                    Assert.Empty(await verify.AuditLogs.Where(row => row.ActorUserId == user.Id).ToListAsync());
                    Assert.Equal(user.SessionGeneration, account.SessionGeneration);
                    Assert.True(passwords.VerifyPassword(account.PasswordHash, change.CurrentPassword));
                    Assert.Equal(2, stored.Count);
                    Assert.All(stored, row => Assert.Null(row.RevokedAt));
                    return;
                }

                Assert.True(passwords.VerifyPassword(account.PasswordHash, change.NewPassword));
                Assert.NotEqual(user.SessionGeneration, account.SessionGeneration);
                Assert.Equal(3, stored.Count);
                var replacement = Assert.Single(stored, row => row.RevokedAt == null);
                Assert.Equal(account.SessionGeneration, replacement.AccountGeneration);
                Assert.DoesNotContain(oldSessions, original => original.Id == replacement.Id);
                Assert.Equal([first.Id, second.Id], events.Select(row => row.TenantId));
                foreach (var row in events)
                {
                    Assert.Equal("Security.AuthorizationStateChanged.v1", row.EventType);
                    Assert.Equal(OutboxEventStatus.Pending, row.Status);
                    using var payload = JsonDocument.Parse(row.PayloadJson);
                    Assert.Equal(row.TenantId, payload.RootElement.GetProperty("tenantId").GetGuid());
                    var body = payload.RootElement.GetProperty("payload");
                    Assert.Equal(user.Id, body.GetProperty("affectedUserId").GetGuid());
                    Assert.Equal("sessionsRevoked", body.GetProperty("change").GetString());
                    Assert.Equal("account", body.GetProperty("scopeType").GetString());
                    var targets = JsonSerializer.Deserialize<RealtimeRoutingTarget[]>(row.RoutingJson, JsonSerializerOptions.Web);
                    Assert.NotNull(targets);
                    var target = Assert.Single(targets);
                    Assert.Equal(RealtimeSubscriptionType.User, target.SubscriptionType);
                    Assert.Equal(user.Id, target.ResourceId);
                }
            });

    private static Session CreateSession(User user) => new()
    {
        UserId = user.Id,
        AccountGeneration = user.SessionGeneration,
        SessionKeyHash = new Sha256TokenHasher().HashToken(Guid.NewGuid().ToString()),
        ExpiresAt = DateTimeOffset.UtcNow.AddHours(1)
    };

    private sealed class Actor(Guid userId, Guid sessionId) : ICurrentUser
    {
        public Guid? UserId => userId;
        public Guid? SessionId => sessionId;
        public string? Email => null;
        public SystemRole? SystemRole => null;
        public bool IsAuthenticated => true;
    }
}
