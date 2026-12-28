using System.Net;
using System.Security.Claims;
using System.Text.Json;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Common.Tenancy;
using Coglatas.Application.Security.Redaction;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Infrastructure.Persistence.SurveyFeedback;
using Coglatas.Tests.PostgreSql;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Coglatas.Tests.Aq;

public sealed partial class FeedbackCsvHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task StoredGrantIssuanceAndReplayRevalidateActualSessionCapabilityAndVisibility() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var (presentationId, answerId) = await SeedAsync(database, host, project, activity);
            await host.LoginAsync();
            using var created = await PostAsync(host.Client, $"/api/v1/core/presentations/{presentationId:D}/feedback-export",
                "stored-grant-native-request", new FeedbackCsvRequest("detail", ["questionLabel", "answerValue"]));
            Assert.Equal(HttpStatusCode.Accepted, created.StatusCode);
            using var payload = JsonDocument.Parse(await created.Content.ReadAsStringAsync());
            var key = new FeedbackExportExecutionKey(host.Tenant.Id, host.Actor.Id,
                payload.RootElement.GetProperty("data").GetProperty("exportRequestId").GetGuid());

            await using var inspection = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var sessionId = await inspection.Sessions.Where(row => row.UserId == host.Actor.Id).Select(row => row.Id).SingleAsync();
            await using var lifetime = host.Services.CreateAsyncScope();
            var services = lifetime.ServiceProvider;
            var accessor = services.GetRequiredService<IHttpContextAccessor>();
            accessor.HttpContext = new DefaultHttpContext
            {
                User = new ClaimsPrincipal(new ClaimsIdentity(
                    [new Claim(ClaimTypes.NameIdentifier, host.Actor.Id.ToString("D")),
                     new Claim("session_id", sessionId.ToString("D"))], "Synthetic test authentication"))
            };
            Guid issuedGrantId;
            try
            {
                var tenant = services.GetRequiredService<CurrentTenantService>();
                tenant.SetTenant(host.Tenant.Id, host.Tenant.Slug);
                var db = services.GetRequiredService<AppDbContext>();
                var clock = services.GetRequiredService<IClock>();
                var actor = services.GetRequiredService<ICurrentUser>();
                var source = (IFeedbackExportWorkSource)services.GetRequiredService<FeedbackCsvService>();
                var audit = services.GetRequiredService<IAuditLogger>();
                var redaction = services.GetRequiredService<IRedactionService>();
                var storage = new FeedbackExportArtifactStorage(new FeedbackExportArtifactStorageTests.TestStorage(), clock);
                var executions = new EfFeedbackExportExecutionStore(db, clock);
                var executor = new FeedbackExportWorkExecutor(source, executions,
                    new EfFeedbackExportReservationStore(db, clock), new FeedbackExportArtifactRenderer(redaction, clock), storage, clock);
                Assert.True(await executor.TryQueueAuthorizedAsync(key, CancellationToken.None));
                Assert.Equal(FeedbackExportAttemptOutcome.Ready,
                    await executor.RunOnceAsync(key, TimeSpan.FromMinutes(1), 2, CancellationToken.None));

                var issuer = new FeedbackExportStoredGrantIssuer(new EfFeedbackExportStoredGrantBoundary(db,
                    services.GetRequiredService<DbContextOptions<AppDbContext>>(), tenant, actor, clock, source, audit));
                const string idempotencyKey = "grant-actual-authority";
                var first = await issuer.IssueAsync(key, idempotencyKey, "issued-receipt", CancellationToken.None);
                Assert.True(first.IsSuccess, first.ErrorDetail?.Code);
                Assert.Equal(first.Value, (await issuer.IssueAsync(
                    key, idempotencyKey, "replayed-receipt", CancellationToken.None)).Value);

                issuedGrantId = first.Value!.Data.GrantId;
                var delivery = new FeedbackExportStoredDelivery(source, executions,
                    new EfFeedbackExportStoredDeliveryBoundary(db, clock, actor, source, audit), storage, clock);
                var delivered = await delivery.DownloadAsync(key, issuedGrantId, SurveyFeedbackExportArtifactFormat.Csv, CancellationToken.None);
                Assert.True(delivered.IsSuccess, delivered.ErrorDetail?.Code);

                var capability = inspection.Set<CapabilityGrant>().Where(row => row.TenantId == key.TenantId &&
                    row.SubjectUserId == key.RequesterId && row.CapabilityKey == "feedback.export.detail");
                var revoked = clock.UtcNow;
                Assert.Equal(1, await capability.ExecuteUpdateAsync(update => update.SetProperty(row => row.RevokedAt, revoked)));
                Assert.False((await issuer.IssueAsync(key, idempotencyKey, "denied-capability-replay", CancellationToken.None)).IsSuccess);
                Assert.Equal(1, await capability.ExecuteUpdateAsync(update => update.SetProperty(row => row.RevokedAt, (DateTimeOffset?)null)));

                var visibility = new AnswerVisibilityDecision { TenantId = key.TenantId, FormSubmissionValueId = answerId };
                visibility.Decide(hide: true, key.RequesterId, "Synthetic grant visibility test", visibility.VersionNo);
                inspection.Add(visibility);
                await inspection.SaveChangesAsync();
                Assert.False((await issuer.IssueAsync(key, idempotencyKey, "denied-visibility-replay", CancellationToken.None)).IsSuccess);
                inspection.Remove(visibility);
                await inspection.SaveChangesAsync();

                Assert.Equal(1, await inspection.Sessions.Where(row => row.Id == sessionId)
                    .ExecuteUpdateAsync(update => update.SetProperty(row => row.RevokedAt, revoked)));
                Assert.False((await issuer.IssueAsync(key, idempotencyKey, "denied-session-replay", CancellationToken.None)).IsSuccess);
                Assert.Equal(1, await inspection.Set<SurveyFeedbackExportStoredGrant>()
                    .CountAsync(row => row.ExportRequestId == key.ExportRequestId));
                Assert.Equal(1, await inspection.AuditLogs.CountAsync(row => row.EntityId == first.Value!.Data.GrantId &&
                    row.Action == IFeedbackExportStoredGrantBoundary.IssuanceAuditAction));
            }
            finally
            {
                accessor.HttpContext = null;
            }

            await GrantExportHistoryAccessAsync(database, host, project, aggregate: false);
            await host.LoginAsync();
            await ArchiveExportHistoryEventAsync(host.Client, activity.Id);
            var history = await ReadExportHistoryDataAsync(host.Client, $"/api/v1/core/events/{activity.Id:D}/management-history");
            var exports = history.GetProperty("items").EnumerateArray().Where(item =>
                item.GetProperty("kind").GetString()!.StartsWith("feedback-export-", StringComparison.Ordinal)).ToArray();
            string[] expectedExportHistoryKinds = ["feedback-export-delivery-authorized", "feedback-export-grant-issued", "feedback-export-requested"];
            Assert.Equal(expectedExportHistoryKinds,
                exports.Select(item => item.GetProperty("kind").GetString()).Order(StringComparer.Ordinal));
            Assert.All(exports, item =>
            {
                Assert.Equal(presentationId, item.GetProperty("targetRef").GetGuid());
                Assert.False(item.TryGetProperty("actorRef", out var actor) && actor.ValueKind != JsonValueKind.Null);
            });
            foreach (var secret in new[] { issuedGrantId.ToString("D"), key.ExportRequestId.ToString("D"), "answerValue", "fictional input" })
                Assert.DoesNotContain(secret, history.GetRawText(), StringComparison.Ordinal);
        });
}
