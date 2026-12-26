using System.Net;
using System.Security.Claims;
using System.Text.Json;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Common.Tenancy;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Infrastructure.Persistence.SurveyFeedback;
using Coglatas.Tests.PostgreSql;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using AdmissionHost = Coglatas.Tests.PostgreSql.ConversationAdmissionHostedHttpTests.AdmissionHost;

namespace Coglatas.Tests.Aq;

public sealed partial class FeedbackCsvHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task StoredCancellationIgnoresSourceChangesAndReauthorizesReplay() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var (presentationId, answerId) = await SeedAsync(database, host, project, activity);
            await host.LoginAsync();
            var key = await RequestCancellationFixtureAsync(host, presentationId);
            var session = await ReadCancellationSessionAsync(database, host.Actor.Id);

            await using var serviceScope = host.Services.CreateAsyncScope();
            var services = serviceScope.ServiceProvider;
            var accessor = BindCancellationActor(services, host, session.Id);
            try
            {
                var exports = services.GetRequiredService<FeedbackCsvService>();
                var db = services.GetRequiredService<AppDbContext>();
                var clock = services.GetRequiredService<IClock>();
                var store = new EfFeedbackExportExecutionStore(db, clock);
                var boundary = CreateStoredCancellationBoundary(services);
                var legacy = await exports.CancelStoredAsync(key.ExportRequestId, boundary, CancellationToken.None);
                Assert.Equal("NotFound", legacy.ErrorDetail?.Code);
                Assert.Null(await store.ReadAsync(key, CancellationToken.None));

                var queued = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryQueueAsync(key, CancellationToken.None));
                await using var authoritative = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                var hidden = new AnswerVisibilityDecision { TenantId = key.TenantId, FormSubmissionValueId = answerId };
                hidden.Decide(true, key.RequesterId, "Synthetic visibility change", hidden.VersionNo);
                authoritative.Add(hidden);
                await authoritative.SaveChangesAsync();
                var stale = await ((IFeedbackExportWorkSource)exports).ReadAsync(key, CancellationToken.None);
                Assert.Equal("ExportExpired", stale.ErrorDetail?.Code);

                var cancelled = await exports.CancelStoredAsync(key.ExportRequestId, boundary, CancellationToken.None);
                Assert.Equal(new FeedbackExportCancellationReceipt(key.ExportRequestId, queued.VersionNo + 1, 0),
                    cancelled.Value);
                var replay = await exports.CancelStoredAsync(key.ExportRequestId, boundary, CancellationToken.None);
                Assert.Equal(cancelled, replay);

                await GrantExportHistoryAccessAsync(database, host, project, aggregate: false);
                var history = await ReadExportHistoryDataAsync(host.Client, $"/api/v1/core/events/{activity.Id:D}/management-history");
                var cancellationAudit = Assert.Single(history.GetProperty("items").EnumerateArray(),
                    row => row.GetProperty("kind").GetString() == "feedback-export-cancelled");
                Assert.Equal(presentationId, cancellationAudit.GetProperty("targetRef").GetGuid());
                Assert.DoesNotContain(key.ExportRequestId.ToString("D"), cancellationAudit.GetRawText(), StringComparison.Ordinal);

                await authoritative.Set<Session>().Where(row => row.Id == session.Id)
                    .ExecuteUpdateAsync(setters => setters.SetProperty(row => row.RevokedAt, clock.UtcNow));
                var revoked = await exports.CancelStoredAsync(key.ExportRequestId, boundary, CancellationToken.None);
                Assert.Equal("AuthenticationRequired", revoked.ErrorDetail?.Code);
                Assert.Null(revoked.Value);
                Assert.Single(await ReadStoredCancellationAuditsAsync(authoritative, key));
            }
            finally
            {
                accessor.HttpContext = null;
            }
        });

    [PostgreSqlFact]
    public Task StoredCancellationRechecksSessionAfterWaitingForRequestLock() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var (presentationId, _) = await SeedAsync(database, host, project, activity);
            await host.LoginAsync();
            var key = await RequestCancellationFixtureAsync(host, presentationId);
            var session = await ReadCancellationSessionAsync(database, host.Actor.Id);

            await using var serviceScope = host.Services.CreateAsyncScope();
            var services = serviceScope.ServiceProvider;
            var accessor = BindCancellationActor(services, host, session.Id);
            try
            {
                var db = services.GetRequiredService<AppDbContext>();
                var clock = services.GetRequiredService<IClock>();
                var store = new EfFeedbackExportExecutionStore(db, clock);
                var queued = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryQueueAsync(key, CancellationToken.None));

                await using var blocker = new NpgsqlConnection(database);
                await blocker.OpenAsync();
                await using var transaction = await blocker.BeginTransactionAsync();
                await using var rowLock = new NpgsqlCommand("""
                    SELECT "Id" FROM survey_feedback_export_requests WHERE "Id" = @request FOR UPDATE
                    """, blocker, transaction);
                rowLock.Parameters.AddWithValue("request", key.ExportRequestId);
                Assert.Equal(key.ExportRequestId, await rowLock.ExecuteScalarAsync());

                using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(15));
                var cancellation = services.GetRequiredService<FeedbackCsvService>()
                    .CancelStoredAsync(key.ExportRequestId, CreateStoredCancellationBoundary(services), deadline.Token);
                await using var observer = new NpgsqlConnection(database);
                await observer.OpenAsync(deadline.Token);
                await using var waiting = new NpgsqlCommand("""
                    SELECT EXISTS (SELECT FROM pg_stat_activity
                        WHERE datname = current_database() AND @blocker = ANY(pg_blocking_pids(pid)))
                    """, observer);
                waiting.Parameters.AddWithValue("blocker", blocker.ProcessID);
                while (!Equals(true, await waiting.ExecuteScalarAsync(deadline.Token)))
                    await Task.Delay(25, deadline.Token);

                await using var authoritative = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                await authoritative.Set<Session>().Where(row => row.Id == session.Id)
                    .ExecuteUpdateAsync(setters => setters.SetProperty(row => row.RevokedAt, clock.UtcNow), deadline.Token);
                await transaction.CommitAsync(deadline.Token);

                var denied = await cancellation;
                Assert.Equal("AuthenticationRequired", denied.ErrorDetail?.Code);
                var persisted = Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(key, CancellationToken.None));
                Assert.Equal(queued.VersionNo, persisted.VersionNo);
                Assert.Equal(queued.State, persisted.State);
                Assert.Empty(await ReadStoredCancellationAuditsAsync(authoritative, key));
            }
            finally
            {
                accessor.HttpContext = null;
            }
        });

    [PostgreSqlFact]
    public Task StoredCancellationRollsBackWhenCapabilityOrProjectAccessIsLostDuringAudit() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var (presentationId, _) = await SeedAsync(database, host, project, activity);
            await host.LoginAsync();
            var key = await RequestCancellationFixtureAsync(host, presentationId);
            var session = await ReadCancellationSessionAsync(database, host.Actor.Id);

            await using var serviceScope = host.Services.CreateAsyncScope();
            var services = serviceScope.ServiceProvider;
            var accessor = BindCancellationActor(services, host, session.Id);
            try
            {
                var db = services.GetRequiredService<AppDbContext>();
                var clock = services.GetRequiredService<IClock>();
                var store = new EfFeedbackExportExecutionStore(db, clock);
                var queued = Assert.IsType<SurveyFeedbackExportExecution>(await store.TryQueueAsync(key, CancellationToken.None));
                await using var authoritative = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                var grants = authoritative.Set<CapabilityGrant>().Where(row => row.TenantId == key.TenantId &&
                    row.SubjectUserId == key.RequesterId && row.ScopeId == project.WorkspaceId &&
                    row.CapabilityKey == "feedback.export.detail");
                var audit = new AfterStagingAudit(services.GetRequiredService<IAuditLogger>(), async token =>
                {
                    Assert.Equal(1, await grants.ExecuteUpdateAsync(
                        setters => setters.SetProperty(row => row.RevokedAt, clock.UtcNow), token));
                });
                var exports = services.GetRequiredService<FeedbackCsvService>();
                var denied = await exports.CancelStoredAsync(key.ExportRequestId,
                    CreateStoredCancellationBoundary(services, audit), CancellationToken.None);
                Assert.Equal("CapabilityDenied", denied.ErrorDetail?.Code);
                var persisted = Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(key, CancellationToken.None));
                Assert.Equal(queued.VersionNo, persisted.VersionNo);
                Assert.Equal(queued.State, persisted.State);
                Assert.Empty(await ReadStoredCancellationAuditsAsync(authoritative, key));

                Assert.Equal(1, await grants.ExecuteUpdateAsync(setters =>
                    setters.SetProperty(row => row.RevokedAt, (DateTimeOffset?)null)));

                // Initial admission can already have a tracked Project copy.
                // Archiving it in a separate scope must still deny commit.
                var projects = authoritative.Set<Project>().Where(row => row.Id == project.Id);
                var projectAudit = new AfterStagingAudit(services.GetRequiredService<IAuditLogger>(), async token =>
                {
                    Assert.Equal(1, await projects.ExecuteUpdateAsync(
                        setters => setters.SetProperty(row => row.Status, ProjectStatus.Archived), token));
                });
                var archived = await exports.CancelStoredAsync(key.ExportRequestId,
                    CreateStoredCancellationBoundary(services, projectAudit), CancellationToken.None);
                Assert.Equal("NotFound", archived.ErrorDetail?.Code);
                var afterArchive = Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(key, CancellationToken.None));
                Assert.Equal(queued.VersionNo, afterArchive.VersionNo);
                Assert.Equal(queued.State, afterArchive.State);
                Assert.Empty(await ReadStoredCancellationAuditsAsync(authoritative, key));

                Assert.Equal(1, await projects.ExecuteUpdateAsync(setters =>
                    setters.SetProperty(row => row.Status, ProjectStatus.Active)));
                var retried = await exports.CancelStoredAsync(key.ExportRequestId,
                    CreateStoredCancellationBoundary(services), CancellationToken.None);
                Assert.Equal(new FeedbackExportCancellationReceipt(key.ExportRequestId, queued.VersionNo + 1, 0),
                    retried.Value);
                Assert.Single(await ReadStoredCancellationAuditsAsync(authoritative, key));
            }
            finally
            {
                accessor.HttpContext = null;
            }
        });

    private static async Task<FeedbackExportExecutionKey> RequestCancellationFixtureAsync(
        AdmissionHost host, Guid presentationId)
    {
        using var response = await PostAsync(host.Client, $"/api/v1/core/presentations/{presentationId:D}/feedback-export",
            "native-stored-cancellation", new FeedbackCsvRequest("detail", ["answerValue"]));
        Assert.Equal(HttpStatusCode.Accepted, response.StatusCode);
        using var payload = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return new(host.Tenant.Id, host.Actor.Id, payload.RootElement.GetProperty("data").GetProperty("exportRequestId").GetGuid());
    }

    private static async Task<Session> ReadCancellationSessionAsync(string database, Guid userId)
    {
        await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
        return await db.Set<Session>().AsNoTracking().SingleAsync(session => session.UserId == userId);
    }

    // Use the real current-user, session, capability and presentation readers.
    // The inactive application command is invoked directly inside this scope.
    private static IHttpContextAccessor BindCancellationActor(IServiceProvider services, AdmissionHost host, Guid sessionId)
    {
        services.GetRequiredService<CurrentTenantService>().SetTenant(host.Tenant.Id, host.Tenant.Slug);
        var accessor = services.GetRequiredService<IHttpContextAccessor>();
        accessor.HttpContext = new DefaultHttpContext
        {
            RequestServices = services,
            User = new ClaimsPrincipal(new ClaimsIdentity(
                [new Claim(ClaimTypes.NameIdentifier, host.Actor.Id.ToString()), new Claim("session_id", sessionId.ToString())],
                "Test"))
        };
        return accessor;
    }

    private static EfFeedbackExportStoredMutationBoundary CreateStoredCancellationBoundary(
        IServiceProvider services, IAuditLogger? audit = null) =>
        new(services.GetRequiredService<AppDbContext>(), services.GetRequiredService<IClock>(),
            services.GetRequiredService<ICurrentUser>(), audit ?? services.GetRequiredService<IAuditLogger>());

    private static Task<AuditLog[]> ReadStoredCancellationAuditsAsync(AppDbContext db, FeedbackExportExecutionKey key) =>
        db.AuditLogs.AsNoTracking().Where(row => row.TenantId == key.TenantId && row.EntityId == key.ExportRequestId &&
            row.Action == IFeedbackExportStoredMutationBoundary.CancellationAuditAction).ToArrayAsync();

    private sealed class AfterStagingAudit(IAuditLogger audit, Func<CancellationToken, Task> afterStage) : IAuditLogger
    {
        public async Task LogAsync(AuditLogEntry entry, CancellationToken cancellationToken = default)
        {
            await audit.LogAsync(entry, cancellationToken);
            await afterStage(cancellationToken);
        }
    }
}
