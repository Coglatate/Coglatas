using System.Net;
using System.Text.Json;
using Coglatas.Application.Forms.SurveyManagement;
using Coglatas.Domain.Entities;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Tests.Aq;

public sealed partial class AqOperatorHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task ReceptionNoticePreferenceIsDefaultOffSelfOnlyAndRevisionChecked() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var route = $"/api/v1/core/events/{activity.Id:D}/reception-notice-subscription";
            using (var guest = AqPostgreSqlScenario.CreateGuestClient(host))
            using (var denied = await guest.GetAsync(route))
                Assert.Equal(HttpStatusCode.Unauthorized, denied.StatusCode);

            await host.LoginAsync();
            using (var notManager = await host.Client.GetAsync(route))
                Assert.Equal(HttpStatusCode.NotFound, notManager.StatusCode);
            await GrantOperatorAsync(database, host, project);

            var defaults = await GetAsync(host.Client, route);
            var preference = Assert.IsType<AqReceptionNoticeSubscription>(
                defaults.Deserialize<AqReceptionNoticeSubscription>(JsonSerializerOptions.Web));
            Assert.Equal(["available", "enabled", "versionNo"],
                defaults.EnumerateObject().Select(property => property.Name).OrderBy(name => name, StringComparer.Ordinal));
            Assert.False(preference.Enabled);
            Assert.False(preference.Available);
            Assert.Equal(0, preference.VersionNo);
            using (var forbiddenSubject = await SendAsync(host.Client, HttpMethod.Put, route,
                new { expectedVersionNo = 0, enabled = true, userId = Guid.NewGuid() }))
                Assert.Equal(HttpStatusCode.BadRequest, forbiddenSubject.StatusCode);

            var subscribed = await WriteAsync(host.Client, HttpMethod.Put, route, new AqSetReceptionNoticeSubscriptionRequest(0, true));
            Assert.True(subscribed.GetProperty("enabled").GetBoolean());
            Assert.Equal(1, subscribed.GetProperty("versionNo").GetInt64());
            using (var stale = await SendAsync(host.Client, HttpMethod.Put, route, new AqSetReceptionNoticeSubscriptionRequest(0, false)))
                Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);
            var same = await WriteAsync(host.Client, HttpMethod.Put, route, new AqSetReceptionNoticeSubscriptionRequest(1, true));
            Assert.Equal(1, same.GetProperty("versionNo").GetInt64());

            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var capability = await db.Set<CapabilityGrant>().SingleAsync(row => row.ScopeId == project.WorkspaceId &&
                row.SubjectUserId == host.Actor.Id && row.CapabilityKey == "survey.manage");
            capability.RevokedAt = DateTimeOffset.UtcNow;
            await db.SaveChangesAsync();
            using (var denied = await host.Client.GetAsync(route))
                Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
            using (var denied = await SendAsync(host.Client, HttpMethod.Put, route, new AqSetReceptionNoticeSubscriptionRequest(1, false)))
                Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);

            capability.RevokedAt = null;
            await db.SaveChangesAsync();
            var unsubscribed = await WriteAsync(host.Client, HttpMethod.Put, route, new AqSetReceptionNoticeSubscriptionRequest(1, false));
            Assert.False(unsubscribed.GetProperty("enabled").GetBoolean());
            Assert.Equal(2, unsubscribed.GetProperty("versionNo").GetInt64());
            var stored = await db.Set<SurveyReceptionNoticeSubscription>().AsNoTracking().SingleAsync();
            Assert.Equal(host.Actor.Id, stored.UserId);
            Assert.Equal(activity.Id, stored.EventId);
            Assert.Equal(project.TenantId, stored.TenantId);
            Assert.False(stored.Enabled);
            Assert.Equal(2, stored.VersionNo);
            Assert.Equal(2, await db.AuditLogs.CountAsync(row => row.EntityId == activity.Id &&
                row.ActorUserId == host.Actor.Id && row.Action == "aq.event.reception-notice.subscription"));
        });
}
