using System.Net;
using System.Text.Json;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Common.Tenancy;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Infrastructure.Persistence.SurveyFeedback;
using Coglatas.Tests.PostgreSql;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using AdmissionHost = Coglatas.Tests.PostgreSql.ConversationAdmissionHostedHttpTests.AdmissionHost;

namespace Coglatas.Tests.Aq;

public sealed partial class FeedbackCsvHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task DurableWorkPageUsesTheActualHttpSessionAndFreshAttemptScopes() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var host = await AdmissionHost.CreateAsync(database, environmentName: "Test",
                    enableDurableFeedbackExports: true, configureFixture: MapDurableWorkPage);
                var (project, activity) = await AqPostgreSqlScenario.SeedEventAsync(database, host);
                var (presentationId, _) = await SeedAsync(database, host, project, activity);
                await host.LoginAsync();

                var route = $"/api/v1/core/presentations/{presentationId:D}/feedback-export";
                var selection = new FeedbackCsvRequest("detail", ["questionLabel", "answerValue"]);
                using var first = await PostAsync(host.Client, route, "durable-work-page-first", selection);
                using var second = await PostAsync(host.Client, route, "durable-work-page-second", selection);
                using var third = await PostAsync(host.Client, route, "durable-work-page-cancelled", selection);
                Assert.Equal(HttpStatusCode.Accepted, first.StatusCode);
                Assert.Equal(HttpStatusCode.Accepted, second.StatusCode);
                Assert.Equal(HttpStatusCode.Accepted, third.StatusCode);
                var firstId = (await ReadExportDataAsync(first)).GetProperty("exportRequestId").GetGuid();
                var secondId = (await ReadExportDataAsync(second)).GetProperty("exportRequestId").GetGuid();
                var cancelledId = (await ReadExportDataAsync(third)).GetProperty("exportRequestId").GetGuid();
                Assert.Equal(3, new[] { firstId, secondId, cancelledId }.Distinct().Count());

                var firstStatus = $"/api/v1/core/presentation-feedback-exports/{firstId:D}";
                var secondStatus = $"/api/v1/core/presentation-feedback-exports/{secondId:D}";
                var cancelledStatus = $"/api/v1/core/presentation-feedback-exports/{cancelledId:D}";
                using var cancellation = await PostAsync(host.Client, cancelledStatus + "/cancel", "durable-work-page-cancelled");
                Assert.Equal(HttpStatusCode.OK, cancellation.StatusCode);

                using var denied = await PostAsync(host.Client,
                    $"/fixture/feedback-exports/{Guid.NewGuid():D}/work-page", "durable-work-page-invalid-anchor");
                Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                await AssertExportStatusAsync(host.Client, firstStatus, "queued", 0);
                await AssertExportStatusAsync(host.Client, secondStatus, "queued", 0);
                await AssertExportStatusAsync(host.Client, cancelledStatus, "cancelled", 0);

                var pageRoute = $"/fixture/feedback-exports/{firstId:D}/work-page";
                using var page = await PostAsync(host.Client, pageRoute, "durable-work-page-run");
                await AssertFixturePageAsync(page, 2);
                await AssertExportStatusAsync(host.Client, firstStatus, "ready", 1);
                await AssertExportStatusAsync(host.Client, secondStatus, "ready", 1);
                await AssertExportStatusAsync(host.Client, cancelledStatus, "cancelled", 0);

                using var replay = await PostAsync(host.Client, pageRoute, "durable-work-page-repeat");
                await AssertFixturePageAsync(replay, 0);

                await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                Assert.Equal(3, await db.Set<SurveyFeedbackExportRequest>().CountAsync());
                Assert.Equal(4, await db.Set<SurveyFeedbackExportArtifactReservation>()
                    .CountAsync(row => row.ExportRequestId == firstId));
                Assert.Equal(4, await db.Set<SurveyFeedbackExportArtifactReservation>()
                    .CountAsync(row => row.ExportRequestId == secondId));
                Assert.False(await db.Set<SurveyFeedbackExportArtifactReservation>()
                    .AnyAsync(row => row.ExportRequestId == cancelledId));
                Assert.Empty(await db.Set<SurveyFeedbackExportStoredGrant>().ToArrayAsync());
                Assert.Empty(await db.Set<SurveyFeedbackExportGrant>().ToArrayAsync());
            });

    private static async Task AssertFixturePageAsync(HttpResponseMessage response, int expected)
    {
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        var receipt = document.RootElement;
        Assert.Equal(expected, receipt.GetProperty("selected").GetInt32());
        Assert.Equal(expected, receipt.GetProperty("ready").GetInt32());
        Assert.Equal(expected, receipt.GetProperty("opened").GetInt32());
        Assert.Equal(expected, receipt.GetProperty("disposed").GetInt32());
        Assert.Equal(expected, receipt.GetProperty("distinctContexts").GetInt32());
        Assert.Equal(0, receipt.GetProperty("active").GetInt32());
    }

    // Fixture-only route. It derives scope from the existing protected request
    // lookup and real authenticated caller, never from a posted actor identity.
    private static void MapDurableWorkPage(WebApplication app) =>
        app.MapPost("/fixture/feedback-exports/{id:guid}/work-page", RunDurableWorkPageAsync).RequireAuthorization();

    private static async Task<IResult> RunDurableWorkPageAsync(Guid id, FeedbackCsvService exports,
        AppDbContext db, CurrentTenantService tenant, ICurrentUser caller, IServiceScopeFactory scopes,
        IClock clock, CancellationToken token)
    {
        var resolved = await exports.FindStoredKeyAsync(id, token);
        if (!resolved.IsSuccess || resolved.Value is not { } key ||
            !tenant.IsAvailable || tenant.IsPlatformScope || tenant.TenantId != key.TenantId ||
            tenant.TenantSlug is not { } slug || !caller.IsAuthenticated || caller.UserId != key.RequesterId ||
            caller.SessionId is not { } session)
            return Results.NotFound();

        var factory = new FixtureWorkPageFactory(scopes, key.TenantId, slug, key.RequesterId, session,
            db.ContextId.InstanceId);
        var worker = new FeedbackExportWorkPage(new EfFeedbackExportPendingWork(db, clock), factory);
        var result = await worker.RunPageAsync(key.TenantId, key.RequesterId, TimeSpan.FromMinutes(2), 3, null, 2, token);
        return Results.Ok(new
        {
            selected = result.SelectedCount,
            ready = result.ReadyCount,
            opened = factory.Opened,
            disposed = factory.Disposed,
            distinctContexts = factory.Contexts.Count,
            active = factory.Active
        });
    }

    // No principal, claims, session or background authority is manufactured.
    // The nested scopes share the actual ambient HTTP caller; the normal source
    // and executor recheck its persisted authority for each attempt.
    private sealed class FixtureWorkPageFactory(IServiceScopeFactory scopes, Guid tenantId,
        string slug, Guid requesterId, Guid sessionId, Guid discoveryContext) : IFeedbackExportWorkAttemptScopeFactory
    {
        public int Opened { get; private set; }
        public int Disposed { get; private set; }
        public int Active { get; private set; }
        public HashSet<Guid> Contexts { get; } = [];

        public async Task<IFeedbackExportWorkAttemptScope> OpenAsync(FeedbackExportExecutionKey key, CancellationToken token)
        {
            token.ThrowIfCancellationRequested();
            if (key.TenantId != tenantId || key.RequesterId != requesterId || Active != 0)
                throw new InvalidOperationException("The fixture attempt scope is invalid.");

            var scope = scopes.CreateAsyncScope();
            try
            {
                var services = scope.ServiceProvider;
                var caller = services.GetRequiredService<ICurrentUser>();
                if (!caller.IsAuthenticated || caller.UserId != requesterId || caller.SessionId != sessionId)
                    throw new InvalidOperationException("The fixture caller changed.");

                services.GetRequiredService<CurrentTenantService>().SetTenant(tenantId, slug);
                var db = services.GetRequiredService<AppDbContext>();
                var context = db.ContextId.InstanceId;
                if (context == discoveryContext || !Contexts.Add(context))
                    throw new InvalidOperationException("The fixture requires a fresh attempt context.");

                var executor = services.GetRequiredService<FeedbackExportWorkExecutor>();
                Opened++;
                Active++;
                return new Attempt(this, scope, executor, key);
            }
            catch
            {
                await scope.DisposeAsync();
                throw;
            }
        }

        private sealed class Attempt(FixtureWorkPageFactory owner, AsyncServiceScope scope,
            FeedbackExportWorkExecutor executor, FeedbackExportExecutionKey key) : IFeedbackExportWorkAttemptScope
        {
            public Task<FeedbackExportAttemptOutcome> RunOnceAsync(TimeSpan lease, int maximumAttempts, CancellationToken token) =>
                executor.RunOnceAsync(key, lease, maximumAttempts, token);

            public async ValueTask DisposeAsync()
            {
                await scope.DisposeAsync();
                owner.Active--;
                owner.Disposed++;
            }
        }
    }
}
