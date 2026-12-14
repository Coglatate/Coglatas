using System.Text.Json;
using Coglatas.Application.Auth;
using Coglatas.Application.Common.Tenancy;
using Coglatas.Application.Realtime;
using Coglatas.Tests.Realtime;
using Coglatas.Web.Realtime;

namespace Coglatas.Tests.PostgreSql;

public sealed partial class FederatedIdentityPostgreSqlTests
{
    [PostgreSqlFact]
    public Task RealtimeAuthorityRejectsExpiredAndRevisionInvalidatedFederatedSessions() =>
        WithDatabase(async database =>
        {
            var graph = await SeedAsync(database);
            var identity = Identity(graph);
            LoginResponse issued;
            await using (var initial = CreateScope(database, graph.Tenant))
            {
                var result = await initial.Service.SignInFederatedAsync(identity, Token);
                Assert.True(result.IsSuccess, result.Error);
                Assert.NotNull(result.Value);
                issued = result.Value;
            }

            // Use the same retained authorization context and subscription
            // before and after expiry. Production authorizers use the actual
            // PostgreSQL session service; only resource dependencies are synthetic.
            var tenant = new CurrentTenantService();
            tenant.SetTenant(graph.Tenant.Id, graph.Tenant.Slug);
            var resources = new RecordingSubscriptionResources();
            var features = new RecordingSubscriptionFeatures();
            var principal = SubscriptionAuthorizationFixture.Principal(
                issued.UserId.ToString(), issued.SessionId.ToString());
            var context = new HubAuthorizationContext(issued.UserId, issued.SessionId, graph.Tenant.Id);
            var subscription = new HubSubscription(
                "synthetic-federated-connection", issued.UserId, issued.SessionId,
                graph.Tenant.Id, RealtimeSubscriptionType.User, issued.UserId,
                "synthetic-user-group", Now);
            var envelope = new DurableEventEnvelope(Guid.NewGuid(),
                "Notifications.NotificationReadStateChanged.v1", 1, Now,
                graph.Tenant.Id, "Synthetic", Guid.NewGuid(), 1, RealtimeActor.System(),
                "synthetic-correlation", "synthetic-causation",
                JsonSerializer.SerializeToElement(new { unreadCount = 1 }));

            await using (var active = CreateScope(database, graph.Tenant, Now.AddMinutes(59)))
            {
                var hub = new HubSubscriptionAuthorizer(active.Sessions, tenant, features,
                    resources, resources, resources);
                var dispatch = RealtimeDispatchDeliveryTests.CreateWithPersistedSessions(active.Sessions);
                Assert.Equal(context, await hub.ValidateConnectionAsync(principal));
                Assert.True(await hub.CanSubscribeAsync(context, RealtimeSubscriptionType.User, issued.UserId));
                Assert.True(await dispatch.CanReceiveAsync(subscription, RealtimeSubscriptionType.User, issued.UserId, envelope));
            }

            await using var expired = CreateScope(database, graph.Tenant, Now.AddHours(1));
            var expiredHub = new HubSubscriptionAuthorizer(expired.Sessions, tenant, features,
                resources, resources, resources);
            var expiredDispatch = RealtimeDispatchDeliveryTests.CreateWithPersistedSessions(expired.Sessions);
            Assert.Null(await expiredHub.ValidateConnectionAsync(principal));
            Assert.False(await expiredHub.CanSubscribeAsync(context, RealtimeSubscriptionType.User, issued.UserId));
            Assert.False(await expiredDispatch.CanReceiveAsync(subscription, RealtimeSubscriptionType.User, issued.UserId, envelope));

            var renewed = await expired.Service.SignInFederatedAsync(identity);
            Assert.True(renewed.IsSuccess, renewed.Error);
            Assert.NotNull(renewed.Value);
            Assert.Equal(issued.UserId, renewed.Value.UserId);
            var renewedPrincipal = SubscriptionAuthorizationFixture.Principal(
                renewed.Value.UserId.ToString(), renewed.Value.SessionId.ToString());
            var renewedContext = context with { SessionId = renewed.Value.SessionId };
            var renewedSubscription = subscription with { SessionId = renewed.Value.SessionId };
            Assert.Equal(renewedContext, await expiredHub.ValidateConnectionAsync(renewedPrincipal));
            Assert.True(await expiredHub.CanSubscribeAsync(renewedContext, RealtimeSubscriptionType.User, issued.UserId));
            Assert.True(await expiredDispatch.CanReceiveAsync(renewedSubscription, RealtimeSubscriptionType.User, issued.UserId, envelope));

            await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                UPDATE federated_identity_connections SET "Enabled"=false WHERE "Id"=@id;
                UPDATE federated_identity_connections SET "Enabled"=true WHERE "Id"=@id;
                """, ("id", graph.ConnectionId));
            Assert.Null(await expiredHub.ValidateConnectionAsync(renewedPrincipal));
            Assert.False(await expiredHub.CanSubscribeAsync(renewedContext, RealtimeSubscriptionType.User, issued.UserId));
            Assert.False(await expiredDispatch.CanReceiveAsync(renewedSubscription, RealtimeSubscriptionType.User, issued.UserId, envelope));
            Assert.False(await expiredDispatch.CanReceiveAsync(subscription, RealtimeSubscriptionType.User, issued.UserId, envelope));
        });
}
