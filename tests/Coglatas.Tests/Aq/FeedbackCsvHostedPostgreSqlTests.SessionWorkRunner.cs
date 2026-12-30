using System.Net;
using System.Text.Json;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Tests.PostgreSql;
using Coglatas.Web.SurveyFeedback;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using AdmissionHost = Coglatas.Tests.PostgreSql.ConversationAdmissionHostedHttpTests.AdmissionHost;

namespace Coglatas.Tests.Aq;

public sealed partial class FeedbackCsvHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task SessionWorkRunnerProcessesBoundedPagesOnlyWithinAnAuthorizedHttpRequest() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var host = await AdmissionHost.CreateAsync(database, environmentName: "Test",
                    enableDurableFeedbackExports: true, configureFixture: MapSessionWorkRunner);
                var (project, activity) = await AqPostgreSqlScenario.SeedEventAsync(database, host);
                var (presentationId, _) = await SeedAsync(database, host, project, activity);
                await host.LoginAsync();

                var route = $"/api/v1/core/presentations/{presentationId:D}/feedback-export";
                var selection = new FeedbackCsvRequest("detail", ["questionLabel", "answerValue"]);
                using var first = await PostAsync(host.Client, route, "session-runner-first", selection);
                using var second = await PostAsync(host.Client, route, "session-runner-second", selection);
                using var third = await PostAsync(host.Client, route, "session-runner-cancelled", selection);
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
                using var cancellation = await PostAsync(host.Client, cancelledStatus + "/cancel", "session-runner-cancelled");
                Assert.Equal(HttpStatusCode.OK, cancellation.StatusCode);

                // A real registered service resolved outside any HTTP request
                // cannot borrow the previously authenticated client's session.
                await using (var detached = host.Services.CreateAsyncScope())
                {
                    var runner = detached.ServiceProvider.GetRequiredService<FeedbackExportSessionWorkRunner>();
                    var denied = await runner.RunPageAsync(firstId, TimeSpan.FromMinutes(2), 3, null, 1,
                        CancellationToken.None);
                    Assert.False(denied.IsSuccess);
                    Assert.Equal("NotFound", denied.ErrorDetail?.Code);
                }

                using var wrongAnchor = await PostAsync(host.Client,
                    $"/fixture/feedback-exports/{Guid.NewGuid():D}/session-work", "session-runner-wrong-anchor");
                Assert.Equal(HttpStatusCode.NotFound, wrongAnchor.StatusCode);
                await AssertExportStatusAsync(host.Client, firstStatus, "queued", 0);
                await AssertExportStatusAsync(host.Client, secondStatus, "queued", 0);

                var workRoute = $"/fixture/feedback-exports/{firstId:D}/session-work";
                using var work = await PostAsync(host.Client, workRoute, "session-runner-page");
                await AssertSessionWorkReceiptAsync(work, selected: 2, ready: 2, pages: 3);
                await AssertExportStatusAsync(host.Client, firstStatus, "ready", 1);
                await AssertExportStatusAsync(host.Client, secondStatus, "ready", 1);
                await AssertExportStatusAsync(host.Client, cancelledStatus, "cancelled", 0);

                using var replay = await PostAsync(host.Client, workRoute, "session-runner-replay");
                await AssertSessionWorkReceiptAsync(replay, selected: 0, ready: 0, pages: 1);
                await AssertExportStatusAsync(host.Client, firstStatus, "ready", 1);
                await AssertExportStatusAsync(host.Client, secondStatus, "ready", 1);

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

    [PostgreSqlFact]
    public Task SessionSingleAttemptLeavesOtherQueuedExportsUntouchedAndDoesNotGrantDelivery() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var host = await AdmissionHost.CreateAsync(database, environmentName: "Test",
                    enableDurableFeedbackExports: true, configureFixture: MapExportAttempt);
                var (project, activity) = await AqPostgreSqlScenario.SeedEventAsync(database, host);
                var (presentationId, _) = await SeedAsync(database, host, project, activity);
                await host.LoginAsync();

                var route = $"/api/v1/core/presentations/{presentationId:D}/feedback-export";
                var selection = new FeedbackCsvRequest("detail", ["questionLabel", "answerValue"]);
                using var first = await PostAsync(host.Client, route, "session-single-first", selection);
                using var second = await PostAsync(host.Client, route, "session-single-second", selection);
                Assert.Equal(HttpStatusCode.Accepted, first.StatusCode);
                Assert.Equal(HttpStatusCode.Accepted, second.StatusCode);
                var firstId = (await ReadExportDataAsync(first)).GetProperty("exportRequestId").GetGuid();
                var secondId = (await ReadExportDataAsync(second)).GetProperty("exportRequestId").GetGuid();
                Assert.NotEqual(firstId, secondId);
                var firstStatus = $"/api/v1/core/presentation-feedback-exports/{firstId:D}";
                var secondStatus = $"/api/v1/core/presentation-feedback-exports/{secondId:D}";

                await using (var detached = host.Services.CreateAsyncScope())
                {
                    var runner = detached.ServiceProvider.GetRequiredService<FeedbackExportSessionWorkRunner>();
                    var denied = await runner.RunSingleAsync(secondId, TimeSpan.FromMinutes(2), 3, CancellationToken.None);
                    Assert.False(denied.IsSuccess);
                    Assert.Equal("NotFound", denied.ErrorDetail?.Code);
                }

                using var wrong = await PostAsync(host.Client,
                    $"/fixture/feedback-exports/{Guid.NewGuid():D}/attempt", "session-single-wrong");
                Assert.Equal(HttpStatusCode.NotFound, wrong.StatusCode);
                await AssertExportStatusAsync(host.Client, firstStatus, "queued", 0);
                await AssertExportStatusAsync(host.Client, secondStatus, "queued", 0);

                var attemptRoute = $"/fixture/feedback-exports/{secondId:D}/attempt";
                using var attempt = await PostAsync(host.Client, attemptRoute, "session-single-target");
                Assert.Equal(HttpStatusCode.NoContent, attempt.StatusCode);
                await AssertExportStatusAsync(host.Client, firstStatus, "queued", 0);
                await AssertExportStatusAsync(host.Client, secondStatus, "ready", 1);

                using var replay = await PostAsync(host.Client, attemptRoute, "session-single-replay");
                Assert.Equal(HttpStatusCode.Conflict, replay.StatusCode);
                await AssertExportStatusAsync(host.Client, firstStatus, "queued", 0);
                await AssertExportStatusAsync(host.Client, secondStatus, "ready", 1);

                using var cancellation = await PostAsync(host.Client, firstStatus + "/cancel", "session-single-cancel");
                Assert.Equal(HttpStatusCode.OK, cancellation.StatusCode);
                using var cancelledAttempt = await PostAsync(host.Client,
                    $"/fixture/feedback-exports/{firstId:D}/attempt", "session-single-cancelled-attempt");
                Assert.Equal(HttpStatusCode.Conflict, cancelledAttempt.StatusCode);
                await AssertExportStatusAsync(host.Client, firstStatus, "cancelled", 0);

                await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                Assert.Equal(2, await db.Set<SurveyFeedbackExportRequest>().CountAsync());
                Assert.Equal(4, await db.Set<SurveyFeedbackExportArtifactReservation>()
                    .CountAsync(row => row.ExportRequestId == secondId));
                Assert.False(await db.Set<SurveyFeedbackExportArtifactReservation>()
                    .AnyAsync(row => row.ExportRequestId == firstId));
                Assert.Empty(await db.Set<SurveyFeedbackExportStoredGrant>().ToArrayAsync());
                Assert.Empty(await db.Set<SurveyFeedbackExportGrant>().ToArrayAsync());
            });

    private static void MapSessionWorkRunner(WebApplication app) =>
        app.MapPost("/fixture/feedback-exports/{id:guid}/session-work", RunSessionWorkFixtureAsync)
            .RequireAuthorization();

    // The fixture supplies bounded host policy and retains continuation
    // identities inside the request. No new production route or public DTO.
    private static async Task<IResult> RunSessionWorkFixtureAsync(Guid id, FeedbackExportSessionWorkRunner runner,
        CancellationToken token)
    {
        FeedbackExportPendingWorkPosition? after = null;
        var selected = 0;
        var ready = 0;
        for (var pages = 1; pages <= 3; pages++)
        {
            var result = await runner.RunPageAsync(id, TimeSpan.FromMinutes(2), 3, after, 1, token);
            if (!result.IsSuccess)
                return Results.NotFound();
            var receipt = result.Value;
            selected += receipt.SelectedCount;
            ready += receipt.ReadyCount;
            after = receipt.Continuation;
            if (after is null)
                return Results.Ok(new { selected, ready, pages });
        }

        return Results.Conflict();
    }

    private static async Task AssertSessionWorkReceiptAsync(HttpResponseMessage response, int selected, int ready, int pages)
    {
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        Assert.Equal(selected, document.RootElement.GetProperty("selected").GetInt32());
        Assert.Equal(ready, document.RootElement.GetProperty("ready").GetInt32());
        Assert.Equal(pages, document.RootElement.GetProperty("pages").GetInt32());
    }
}
