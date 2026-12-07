using System.Text.Json;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Common.Tenancy;
using Coglatas.Application.Notifications;
using Coglatas.Application.Realtime;
using Coglatas.Domain.Entities;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Coglatas.Tests.Aq;

public sealed partial class AqPublicSurveyHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task ReceptionNoticesReauthorizeDelayedDeliveryAndReadsAgainstTheExactOptIn() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var survey = await SeedAsync(database, host, project, activity);
            await AqOperatorHostedPostgreSqlTests.GrantOperatorAsync(database, host, project);
            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var preference = SurveyReceptionNoticeSubscription.Enroll(activity, host.Actor.Id);
            var targetRevision = await db.Set<SurveyTarget>().Where(row => row.Id == survey.TargetId)
                .Select(row => row.VersionNo).SingleAsync();
            var notice = new Notification
            {
                TenantId = project.TenantId,
                UserId = host.Actor.Id,
                Title = AqReceptionNotice.Title,
                RelatedEntityType = AqReceptionNotice.RelatedEntityType,
                RelatedEntityId = survey.TargetId,
                LogicalKey = AqReceptionNotice.LogicalKey(survey.TargetId, targetRevision, preference.Id, preference.VersionNo),
                CreatedAt = DateTimeOffset.UtcNow,
                StateVersion = 1
            };
            db.AddRange(preference, notice);
            await db.SaveChangesAsync();

            var envelope = new DurableEventEnvelope(Guid.NewGuid(), "Notifications.NotificationCreated.v1", 1,
                notice.CreatedAt, notice.TenantId, nameof(Notification), notice.Id, notice.StateVersion, RealtimeActor.System(),
                null, null, JsonSerializer.SerializeToElement(new
                {
                    notificationId = notice.Id,
                    stateVersion = notice.StateVersion,
                    requiresRefetch = true
                }));
            await AssertAvailabilityAsync(true);

            var grant = await db.Set<CapabilityGrant>().SingleAsync(row => row.SubjectUserId == host.Actor.Id &&
                row.ScopeId == project.WorkspaceId && row.CapabilityKey == "survey.manage");
            grant.RevokedAt = DateTimeOffset.UtcNow;
            await db.SaveChangesAsync();
            await AssertAvailabilityAsync(false);

            grant.RevokedAt = null;
            preference.SetEnabled(1, false);
            await db.SaveChangesAsync();
            await AssertAvailabilityAsync(false);

            preference.SetEnabled(2, true);
            await db.SaveChangesAsync();
            await AssertAvailabilityAsync(false);

            async Task AssertAvailabilityAsync(bool expected)
            {
                await using var scope = host.Services.CreateAsyncScope();
                var services = scope.ServiceProvider;
                services.GetRequiredService<CurrentTenantService>().SetTenant(host.Tenant.Id, host.Tenant.Slug);
                var resolver = services.GetRequiredService<INotificationTargetResolver>();
                Assert.Equal(expected, await resolver.CanDeliverCreatedAsync(notice.TenantId, notice.UserId, envelope));
                var embedded = envelope with { Payload = JsonSerializer.SerializeToElement(new { title = AqReceptionNotice.Title }) };
                Assert.False(await resolver.CanDeliverCreatedAsync(notice.TenantId, notice.UserId, embedded));

                var navigation = await resolver.ResolveAsync(notice.TenantId, notice.UserId, notice.Id);
                Assert.True(navigation.IsOwned);
                Assert.Equal(expected, navigation.IsAvailable);
                Assert.Equal(expected ? $"/aq/manage/{activity.Id}" : null, navigation.Route);

                var notifications = services.GetRequiredService<INotificationService>();
                var page = await notifications.ListAsync(notice.UserId, 1, 10);
                Assert.Equal(expected, page.Items.Any(row => row.Id == notice.Id));
                Assert.Equal(expected ? 1 : 0, await notifications.GetUnreadCountAsync(notice.UserId));
            }
        });
}
