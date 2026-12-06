using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Coglatas.Application.Common.Tenancy;
using Coglatas.Application.Forms.SurveyManagement;
using Coglatas.Application.Notifications;
using Coglatas.Domain.Entities;
using Coglatas.Tests.PostgreSql;
using Coglatas.Web.Notifications;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace Coglatas.Tests.Aq;

public sealed partial class AqPublicSurveyHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task DefaultTargetStopCreatesNoReceptionNoticeIntent() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var survey = await SeedAsync(database, host, project, activity);
            await AqOperatorHostedPostgreSqlTests.GrantOperatorAsync(database, host, project);
            await host.LoginAsync();
            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var version = await db.Set<SurveyTarget>().Where(row => row.Id == survey.TargetId)
                .Select(row => row.VersionNo).SingleAsync();

            await SetReceptionStopAsync(host.Client, survey.TargetId, version, true);

            Assert.Empty(await db.Set<SurveyReceptionStopNoticeIntent>().ToListAsync());
            Assert.Empty(await db.Notifications.ToListAsync());
        });

    [PostgreSqlFact]
    public Task ExplicitTargetStopPinsCommittedEnrollmentAndStagesOneReferenceNotice() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var survey = await SeedAsync(database, host, project, activity);
            await AqOperatorHostedPostgreSqlTests.GrantOperatorAsync(database, host, project);
            await host.LoginAsync();
            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var version = await db.Set<SurveyTarget>().Where(row => row.Id == survey.TargetId)
                .Select(row => row.VersionNo).SingleAsync();
            var subscriptionId = Guid.NewGuid();
            using (var response = await host.Client.GetAsync($"/api/v1/core/events/{activity.Id:D}/reception-notice-subscription"))
            {
                response.EnsureSuccessStatusCode();
                using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
                Assert.True(body.RootElement.GetProperty("data").GetProperty("available").GetBoolean());
            }


            version = await SetReceptionStopAsync(host.Client, survey.TargetId, version, true);
            version = await SetReceptionStopAsync(host.Client, survey.TargetId, version, true);
            var first = await db.Set<SurveyReceptionStopNoticeIntent>().AsNoTracking().SingleAsync();
            Assert.Equal(0, first.EnrollmentWatermark);
            Assert.Empty(await db.Notifications.ToListAsync());

            // Exercise the preceding binary's write shape without supplying the generated ordinal.
            await db.Database.ExecuteSqlInterpolatedAsync($"""
                INSERT INTO survey_reception_notice_subscriptions
                    ("Id", "TenantId", "EventId", "UserId", "Enabled", "VersionNo")
                VALUES ({subscriptionId}, {activity.TenantId}, {activity.Id}, {host.Actor.Id}, TRUE, 1)
                """);
            Assert.Equal(1, await ReadOrdinalAsync());
            await ProcessOneAsync();

            version = await SetReceptionStopAsync(host.Client, survey.TargetId, version, false);
            version = await SetReceptionStopAsync(host.Client, survey.TargetId, version, true);
            await db.Database.ExecuteSqlInterpolatedAsync($"""
                UPDATE survey_reception_notice_subscriptions SET "Enabled" = FALSE, "VersionNo" = 2
                WHERE "Id" = {subscriptionId}
                """);
            Assert.Equal(1, await ReadOrdinalAsync());
            await db.Database.ExecuteSqlInterpolatedAsync($"""
                UPDATE survey_reception_notice_subscriptions SET "Enabled" = TRUE, "VersionNo" = 3
                WHERE "Id" = {subscriptionId}
                """);
            Assert.Equal(2, await ReadOrdinalAsync());
            await ProcessOneAsync();
            Assert.Empty(await db.Notifications.ToListAsync());

            version = await SetReceptionStopAsync(host.Client, survey.TargetId, version, false);
            version = await SetReceptionStopAsync(host.Client, survey.TargetId, version, true);
            var grant = await db.Set<CapabilityGrant>().SingleAsync(row => row.SubjectUserId == host.Actor.Id &&
                row.ScopeId == project.WorkspaceId && row.CapabilityKey == "survey.manage");
            grant.RevokedAt = DateTimeOffset.UtcNow;
            await db.SaveChangesAsync();
            await ProcessOneAsync();
            Assert.Empty(await db.Notifications.ToListAsync());
            grant.RevokedAt = null;
            await db.SaveChangesAsync();
            version = await SetReceptionStopAsync(host.Client, survey.TargetId, version, false);
            var finalVersion = await SetReceptionStopAsync(host.Client, survey.TargetId, version, true);
            var finalIntent = await db.Set<SurveyReceptionStopNoticeIntent>().AsNoTracking()
                .SingleAsync(row => row.StopRevision == finalVersion);
            Assert.Equal(2, finalIntent.EnrollmentWatermark);
            await using (var eligibility = host.Services.CreateAsyncScope())
            {
                eligibility.ServiceProvider.GetRequiredService<CurrentTenantService>().SetTenant(host.Tenant.Id, host.Tenant.Slug);
                var authorization = eligibility.ServiceProvider.GetRequiredService<AqReceptionNoticeAuthorization>();
                var key = AqReceptionNotice.LogicalKey(survey.TargetId, finalVersion, subscriptionId, 3);
                Assert.NotNull(await authorization.ResolveAsync(survey.TargetId, host.Actor.Id, key, CancellationToken.None));
            }
            var diagnostics = new ReceptionWorkerLog();
            using var worker = ActivatorUtilities.CreateInstance<AqReceptionStopNoticeWorker>(host.Services, diagnostics);
            await worker.RunOnceAsync(CancellationToken.None);
            await worker.RunOnceAsync(CancellationToken.None);

            var completedIntent = await db.Set<SurveyReceptionStopNoticeIntent>().AsNoTracking()
                .SingleAsync(row => row.StopRevision == finalVersion);
            Assert.True(completedIntent.CompletedAt.HasValue,
                $"The intent remained incomplete. Active claim: {completedIntent.ClaimToken.HasValue}. {string.Join(" | ", diagnostics.Messages)}");
            var notice = await db.Notifications.AsNoTracking().SingleAsync();
            Assert.Equal(host.Actor.Id, notice.UserId);
            Assert.Equal(AqReceptionNotice.Title, notice.Title);
            Assert.Null(notice.Body);
            Assert.Equal(survey.TargetId, notice.RelatedEntityId);
            Assert.Equal(AqReceptionNotice.LogicalKey(survey.TargetId, finalVersion, subscriptionId, 3), notice.LogicalKey);
            var signal = await db.OutboxEvents.AsNoTracking()
                .SingleAsync(row => row.AggregateId == notice.Id && row.EventType == "Notifications.NotificationCreated.v1");
            using var payload = JsonDocument.Parse(signal.PayloadJson);
            Assert.Equal(new[] { "notificationId", "requiresRefetch", "stateVersion" },
                payload.RootElement.GetProperty("payload").EnumerateObject().Select(property => property.Name).Order(StringComparer.Ordinal));
            Assert.True(payload.RootElement.GetProperty("payload").GetProperty("requiresRefetch").GetBoolean());
            Assert.Equal(4, await db.Set<SurveyReceptionStopNoticeIntent>().CountAsync(row => row.CompletedAt != null));

            Task<long> ReadOrdinalAsync() => db.Set<SurveyReceptionNoticeSubscription>()
                .Where(row => row.Id == subscriptionId).Select(row => row.EnrollmentOrdinal).SingleAsync();

            async Task ProcessOneAsync()
            {
                await using var claimScope = host.Services.CreateAsyncScope();
                var taken = await Processor(claimScope.ServiceProvider).ClaimNextAsync(CancellationToken.None);
                Assert.True(taken.IsSuccess, taken.Error);
                var claim = Assert.IsType<AqReceptionStopNoticeClaim>(taken.Value);
                await db.Database.ExecuteSqlInterpolatedAsync($"""
                    UPDATE survey_reception_stop_notice_intents SET "ClaimExpiresAt" = now() - interval '1 minute'
                    WHERE "Id" = {claim.IntentId}
                    """);
                await using var takeoverScope = host.Services.CreateAsyncScope();
                var again = await Processor(takeoverScope.ServiceProvider).ClaimNextAsync(CancellationToken.None);
                Assert.True(again.IsSuccess, again.Error);
                var current = Assert.IsType<AqReceptionStopNoticeClaim>(again.Value);
                Assert.Equal(claim.IntentId, current.IntentId);
                Assert.NotEqual(claim.Token, current.Token);
                await using var deniedScope = host.Services.CreateAsyncScope();
                var bad = await Processor(deniedScope.ServiceProvider)
                    .ProcessPageAsync(claim, CancellationToken.None);
                Assert.False(bad.IsSuccess);

                await using var workScope = host.Services.CreateAsyncScope();
                var processed = await Processor(workScope.ServiceProvider).ProcessPageAsync(current, CancellationToken.None);
                Assert.True(processed.IsSuccess, processed.Error);

                await using var replayScope = host.Services.CreateAsyncScope();
                var replay = await Processor(replayScope.ServiceProvider).ProcessPageAsync(current, CancellationToken.None);
                Assert.False(replay.IsSuccess);
                var remaining = await Processor(replayScope.ServiceProvider).ClaimNextAsync(CancellationToken.None);
                Assert.True(remaining.IsSuccess, remaining.Error);
                Assert.Null(remaining.Value);
            }

            AqReceptionStopNoticeProcessor Processor(IServiceProvider services)
            {
                services.GetRequiredService<CurrentTenantService>().SetTenant(host.Tenant.Id, host.Tenant.Slug);
                return services.GetRequiredService<AqReceptionStopNoticeProcessor>();
            }
        }, enableReceptionStopNotices: true);

    private sealed class ReceptionWorkerLog : ILogger<AqReceptionStopNoticeWorker>
    {
        public List<string> Messages { get; } = [];
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel logLevel) => true;
        public void Log<TState>(LogLevel level, EventId eventId, TState state, Exception? exception,
            Func<TState, Exception?, string> formatter) => Messages.Add(formatter(state, exception));
    }

    private static async Task<long> SetReceptionStopAsync(HttpClient client, Guid targetId, long expected, bool stopped)
    {
        using var request = new HttpRequestMessage(HttpMethod.Patch, $"/api/v1/core/survey-targets/{targetId:D}")
        {
            Content = JsonContent.Create(new { expectedVersionNo = expected, receptionStopped = stopped })
        };
        using var response = await SendAsync(client, request, includeCsrf: true);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        using var responseBody = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return responseBody.RootElement.GetProperty("data").GetProperty("versionNo").GetInt64();
    }
}
