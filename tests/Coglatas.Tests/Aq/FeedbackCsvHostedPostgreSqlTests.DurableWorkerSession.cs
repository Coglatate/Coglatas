using System.Net;
using System.Security.Claims;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Common.Tenancy;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Tests.PostgreSql;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using AdmissionHost = Coglatas.Tests.PostgreSql.ConversationAdmissionHostedHttpTests.AdmissionHost;

namespace Coglatas.Tests.Aq;

public sealed partial class FeedbackCsvHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task DurableWorkerRequiresActualCurrentSessionBeforeClaimingWork() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var host = await AdmissionHost.CreateAsync(database, environmentName: "Test",
                    enableDurableFeedbackExports: true, configureFixture: MapExportAttempt);
                var (project, activity) = await AqPostgreSqlScenario.SeedEventAsync(database, host);
                var (presentationId, _) = await SeedAsync(database, host, project, activity);
                await host.LoginAsync();

                var route = $"/api/v1/core/presentations/{presentationId:D}/feedback-export";
                using var created = await PostAsync(host.Client, route, "durable-worker-session-boundary",
                    new FeedbackCsvRequest("detail", ["questionLabel", "answerValue"]));
                Assert.Equal(HttpStatusCode.Accepted, created.StatusCode);
                var id = (await ReadExportDataAsync(created)).GetProperty("exportRequestId").GetGuid();
                var key = new FeedbackExportExecutionKey(host.Tenant.Id, host.Actor.Id, id);
                var statusRoute = $"/api/v1/core/presentation-feedback-exports/{id:D}";
                await AssertExportStatusAsync(host.Client, statusRoute, "queued", 0);

                await using var inspection = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                var session = await inspection.Sessions.Where(row => row.UserId == key.RequesterId)
                    .Select(row => row.Id).SingleAsync();

                // A valid queued request and tenant scope do not identify a
                // current caller. Also exercise authenticated-looking claims
                // without a persisted live session, strictly inside the fixture.
                await AssertWorkerSessionDeniedAsync(host.Services, host.Tenant.Slug, key, null);
                await AssertWorkerSessionDeniedAsync(host.Services, host.Tenant.Slug, key, WorkerPrincipal(key.RequesterId, null));
                await AssertWorkerSessionDeniedAsync(host.Services, host.Tenant.Slug, key,
                    WorkerPrincipal(key.RequesterId, Guid.NewGuid()));

                Assert.Equal(1, await inspection.Sessions.Where(row => row.Id == session)
                    .ExecuteUpdateAsync(update => update.SetProperty(row => row.RevokedAt, DateTimeOffset.UtcNow)));
                await AssertWorkerSessionDeniedAsync(host.Services, host.Tenant.Slug, key,
                    WorkerPrincipal(key.RequesterId, session));

                // The denied attempts have not consumed a claim, enrolled new
                // work, or reserved artifacts. A real fresh HTTP login remains
                // necessary for the positive attempt through the fixture.
                Assert.False(await inspection.Set<SurveyFeedbackExportArtifactReservation>()
                    .AnyAsync(row => row.ExportRequestId == id));
                Assert.False(await inspection.Set<SurveyFeedbackExportStoredGrant>()
                    .AnyAsync(row => row.ExportRequestId == id));
                await host.LoginAsync();
                await AssertExportStatusAsync(host.Client, statusRoute, "queued", 0);
                using var attempt = await PostAsync(host.Client, $"/fixture/feedback-exports/{id:D}/attempt",
                    "durable-worker-session-positive");
                Assert.Equal(HttpStatusCode.NoContent, attempt.StatusCode);
                await AssertExportStatusAsync(host.Client, statusRoute, "ready", 1);
                Assert.Equal(4, await inspection.Set<SurveyFeedbackExportArtifactReservation>()
                    .CountAsync(row => row.ExportRequestId == id));
                Assert.False(await inspection.Set<SurveyFeedbackExportStoredGrant>()
                    .AnyAsync(row => row.ExportRequestId == id));
            });

    private static async Task AssertWorkerSessionDeniedAsync(IServiceProvider root, string tenantSlug,
        FeedbackExportExecutionKey key, ClaimsPrincipal? principal)
    {
        await using var scope = root.CreateAsyncScope();
        var services = scope.ServiceProvider;
        services.GetRequiredService<CurrentTenantService>().SetTenant(key.TenantId, tenantSlug);
        var accessor = services.GetRequiredService<IHttpContextAccessor>();
        Assert.Null(accessor.HttpContext);
        if (principal is not null)
            accessor.HttpContext = new DefaultHttpContext { User = principal };

        try
        {
            var token = CancellationToken.None;
            var store = services.GetRequiredService<IFeedbackExportExecutionStore>();
            var before = Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(key, token));
            Assert.Equal(SurveyFeedbackExportExecutionState.Queued, before.State);
            Assert.Equal(0, before.AttemptCount);

            var source = services.GetRequiredService<IFeedbackExportWorkSource>();
            var denied = await source.ReadAsync(key, token);
            Assert.False(denied.IsSuccess);
            Assert.Null(denied.Value);
            Assert.Equal("AuthenticationRequired", denied.ErrorDetail?.Code);
            var executor = services.GetRequiredService<FeedbackExportWorkExecutor>();
            Assert.Equal(FeedbackExportAttemptOutcome.Unavailable,
                await executor.RunOnceAsync(key, TimeSpan.FromMinutes(2), 3, token));

            var after = Assert.IsType<SurveyFeedbackExportExecution>(await store.ReadAsync(key, token));
            Assert.Equal(before.VersionNo, after.VersionNo);
            Assert.Equal(before.LastTransitionAtUtc, after.LastTransitionAtUtc);
            Assert.Equal(SurveyFeedbackExportExecutionState.Queued, after.State);
            Assert.Equal(0, after.AttemptCount);
            Assert.Null(after.ClaimToken);
            Assert.Null(after.CompletedClaimToken);
            Assert.Empty(after.Artifacts);
            var db = services.GetRequiredService<AppDbContext>();
            Assert.False(await db.Set<SurveyFeedbackExportArtifactReservation>()
                .AnyAsync(row => row.ExportRequestId == key.ExportRequestId, token));
        }
        finally
        {
            accessor.HttpContext = null;
        }
    }

    private static ClaimsPrincipal WorkerPrincipal(Guid requesterId, Guid? sessionId)
    {
        var claims = new List<Claim> { new(ClaimTypes.NameIdentifier, requesterId.ToString("D")) };
        if (sessionId is { } session)
            claims.Add(new Claim("session_id", session.ToString("D")));
        return new ClaimsPrincipal(new ClaimsIdentity(claims, "Synthetic fixture authentication"));
    }
}
