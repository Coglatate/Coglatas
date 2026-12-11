using Coglatas.Application.Auth;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Tests.PostgreSql;

public sealed partial class FederatedIdentityPostgreSqlTests
{
    [PostgreSqlFact]
    public Task ReadOnlyAuthorityObservesFederatedAndLocalSessionsWithoutRecordingActivity() =>
        WithDatabase(async database =>
        {
            var graph = await SeedAsync(database);
            await using (var setup = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database))
            {
                setup.TenantUsers.Add(new TenantUser
                {
                    TenantId = graph.Tenant.Id,
                    UserId = graph.Inviter.Id,
                    Role = TenantUserRole.Member,
                    Status = TenantUserStatus.Active
                });
                await setup.SaveChangesAsync();
            }

            LoginResponse external;
            LoginResponse local;
            await using (var initial = CreateScope(database, graph.Tenant))
            {
                var issued = await initial.Service.SignInFederatedAsync(Identity(graph), Token);
                Assert.True(issued.IsSuccess, issued.Error);
                external = Assert.IsType<LoginResponse>(issued.Value);
                var signedIn = await initial.Service.LoginAsync(new LoginRequest(graph.Inviter.Email, "SyntheticInviterPassword123"));
                Assert.True(signedIn.IsSuccess, signedIn.Error);
                local = Assert.IsType<LoginResponse>(signedIn.Value);
            }

            var before = await CaptureAuthorityObservationStateAsync(database);
            var observationTime = Now.AddMinutes(30);
            for (var attempt = 0; attempt < 2; attempt++)
            {
                await using var scope = CreateScope(database, graph.Tenant, observationTime);
                IReadOnlySessionAuthority reader = scope.Sessions;
                var first = await reader.InspectAsync(external.UserId, external.SessionId, graph.Tenant.Id);
                Assert.True(first.Validation.IsValid);
                Assert.Equal(SystemRole.User, first.Validation.CurrentSystemRole);
                Assert.True(first.IsFederated);
                Assert.Equal(Now.AddHours(1), first.ExpiresAt);

                var second = await reader.InspectAsync(local.UserId, local.SessionId, graph.Tenant.Id);
                Assert.True(second.Validation.IsValid);
                Assert.False(second.IsFederated);
                Assert.Equal(Now.AddHours(8), second.ExpiresAt);
                Assert.False(scope.Context.ChangeTracker.HasChanges());
            }

            AssertAuthorityObservationUnchanged(before, await CaptureAuthorityObservationStateAsync(database));

            // Normal request validation still records activity and never
            // extends the federated absolute deadline.
            await using (var active = CreateScope(database, graph.Tenant, observationTime))
                Assert.True((await active.Sessions.ValidateSessionAsync(
                    external.UserId, external.SessionId, graph.Tenant.Id, true)).IsValid);
            await using var verify = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var persisted = await verify.Sessions.SingleAsync(item => item.Id == external.SessionId);
            Assert.Equal(observationTime, persisted.LastSeenAt);
            Assert.Equal(Now.AddHours(1), persisted.ExpiresAt);
        });

    [PostgreSqlFact]
    public Task ReadOnlyAuthorityRejectsExpiredAndRevisionInvalidatedSessionsWithoutRecordingDenialAudits() =>
        WithDatabase(async database =>
        {
            var graph = await SeedAsync(database);
            LoginResponse issued;
            await using (var initial = CreateScope(database, graph.Tenant))
            {
                var result = await initial.Service.SignInFederatedAsync(Identity(graph), Token);
                Assert.True(result.IsSuccess, result.Error);
                issued = Assert.IsType<LoginResponse>(result.Value);
            }

            var beforeExpiry = await CaptureAuthorityObservationStateAsync(database);
            await using (var expired = CreateScope(database, graph.Tenant, Now.AddHours(1)))
            {
                Assert.Equal(new SessionAuthorityObservation(SessionValidationResult.Failure("SessionExpired")),
                    await expired.Sessions.InspectAsync(issued.UserId, issued.SessionId, graph.Tenant.Id));
                Assert.False(expired.Context.ChangeTracker.HasChanges());
            }
            AssertAuthorityObservationUnchanged(beforeExpiry, await CaptureAuthorityObservationStateAsync(database));

            await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                UPDATE federated_identity_connections SET "Enabled"=false WHERE "Id"=@id;
                UPDATE federated_identity_connections SET "Enabled"=true WHERE "Id"=@id;
                """, ("id", graph.ConnectionId));
            var beforeRevisionCheck = await CaptureAuthorityObservationStateAsync(database);
            await using (var revised = CreateScope(database, graph.Tenant, Now.AddMinutes(10)))
            {
                Assert.Equal(new SessionAuthorityObservation(SessionValidationResult.Failure("FederatedSessionAuthorityChanged")),
                    await revised.Sessions.InspectAsync(issued.UserId, issued.SessionId, graph.Tenant.Id));
                Assert.False(revised.Context.ChangeTracker.HasChanges());
            }
            AssertAuthorityObservationUnchanged(beforeRevisionCheck, await CaptureAuthorityObservationStateAsync(database));

            // The normal validation boundary still emits its existing
            // security/audit records for a rejected request.
            await using (var request = CreateScope(database, graph.Tenant, Now.AddMinutes(10)))
            {
                var denied = await request.Sessions.ValidateSessionAsync(issued.UserId, issued.SessionId, graph.Tenant.Id, true);
                Assert.False(denied.IsValid);
                Assert.Equal("FederatedSessionAuthorityChanged", denied.FailureReason);
            }
            var afterRequest = await CaptureAuthorityObservationStateAsync(database);
            AssertSessionRowsUnchanged(beforeRevisionCheck.Sessions, afterRequest.Sessions);
            Assert.True(afterRequest.AuditCount > beforeRevisionCheck.AuditCount);
            Assert.True(afterRequest.SecurityCount > beforeRevisionCheck.SecurityCount);
        });

    [PostgreSqlFact]
    public Task ReadOnlyAuthorityRequiresExactOwnerActiveTenantAndFederationAuthority() =>
        WithDatabase(async database =>
        {
            var graph = await SeedAsync(database);
            LoginResponse issued;
            await using (var initial = CreateScope(database, graph.Tenant))
            {
                var result = await initial.Service.SignInFederatedAsync(Identity(graph), Token);
                Assert.True(result.IsSuccess, result.Error);
                issued = Assert.IsType<LoginResponse>(result.Value);
            }

            var before = await CaptureAuthorityObservationStateAsync(database);
            await using (var scope = CreateScope(database, graph.Tenant, Now.AddMinutes(10)))
            {
                Assert.Equal(new SessionAuthorityObservation(SessionValidationResult.Failure("SessionNotFound")),
                    await scope.Sessions.InspectAsync(graph.Inviter.Id, issued.SessionId, graph.Tenant.Id));
                Assert.Equal(new SessionAuthorityObservation(SessionValidationResult.Failure("SessionNotFound")),
                    await scope.Sessions.InspectAsync(issued.UserId, Guid.NewGuid(), graph.Tenant.Id));
                Assert.Equal(new SessionAuthorityObservation(SessionValidationResult.Failure("TenantMembershipInactive")),
                    await scope.Sessions.InspectAsync(issued.UserId, issued.SessionId, Guid.NewGuid()));
                Assert.Equal(new SessionAuthorityObservation(SessionValidationResult.Failure("FederatedSessionAuthorityChanged")),
                    await scope.WithoutFederation.InspectAsync(issued.UserId, issued.SessionId, graph.Tenant.Id));
                Assert.False(scope.Context.ChangeTracker.HasChanges());
            }
            AssertAuthorityObservationUnchanged(before, await CaptureAuthorityObservationStateAsync(database));
        });

    private static async Task<AuthorityObservationState> CaptureAuthorityObservationStateAsync(string database)
    {
        await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
        var sessions = await db.Sessions.AsNoTracking().OrderBy(item => item.Id)
            .Select(item => new AuthoritySessionState(item.Id, item.LastSeenAt, item.ExpiresAt, item.RevokedAt))
            .ToArrayAsync();
        return new AuthorityObservationState(sessions,
            await db.AuditLogs.CountAsync(), await db.SecurityEvents.CountAsync());
    }

    private static void AssertAuthorityObservationUnchanged(AuthorityObservationState before, AuthorityObservationState after)
    {
        AssertSessionRowsUnchanged(before.Sessions, after.Sessions);
        Assert.Equal(before.AuditCount, after.AuditCount);
        Assert.Equal(before.SecurityCount, after.SecurityCount);
    }

    private static void AssertSessionRowsUnchanged(
        AuthoritySessionState[] before, AuthoritySessionState[] after)
    {
        Assert.Equal(before.Length, after.Length);
        for (var index = 0; index < before.Length; index++)
        {
            Assert.Equal(before[index].Id, after[index].Id);
            Assert.Equal(before[index].LastSeenAt, after[index].LastSeenAt);
            Assert.Equal(before[index].ExpiresAt, after[index].ExpiresAt);
            Assert.Equal(before[index].RevokedAt, after[index].RevokedAt);
        }
    }

    private sealed record AuthoritySessionState(Guid Id, DateTimeOffset? LastSeenAt, DateTimeOffset ExpiresAt, DateTimeOffset? RevokedAt);
    private sealed record AuthorityObservationState(AuthoritySessionState[] Sessions, int AuditCount, int SecurityCount);
}
