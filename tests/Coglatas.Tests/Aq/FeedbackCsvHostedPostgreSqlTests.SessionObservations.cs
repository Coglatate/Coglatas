using System.Collections.Concurrent;
using System.Net;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Tests.PostgreSql;
using Coglatas.Web.SurveyFeedback;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using AdmissionHost = Coglatas.Tests.PostgreSql.ConversationAdmissionHostedHttpTests.AdmissionHost;

namespace Coglatas.Tests.Aq;

public sealed partial class FeedbackCsvHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task SessionObservationsExcludeDeniedAnchorsAndCountAcknowledgedSingleAndPageReceipts() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                var observed = new RequestReceiptObservations();
                await using var host = await AdmissionHost.CreateAsync(database, environmentName: "Test",
                    enableDurableFeedbackExports: true, configureFixture: app =>
                    {
                        MapExportAttempt(app);
                        MapSessionWorkRunner(app);
                    }, feedbackExportObservations: observed);
                var (project, activity) = await AqPostgreSqlScenario.SeedEventAsync(database, host);
                var (presentationId, _) = await SeedAsync(database, host, project, activity);
                await host.LoginAsync();
                var create = $"/api/v1/core/presentations/{presentationId:D}/feedback-export";
                var selection = new FeedbackCsvRequest("detail", ["questionLabel", "answerValue"]);
                using var first = await PostAsync(host.Client, create, "observed-single", selection);
                using var second = await PostAsync(host.Client, create, "observed-page", selection);
                Assert.Equal(HttpStatusCode.Accepted, first.StatusCode);
                Assert.Equal(HttpStatusCode.Accepted, second.StatusCode);
                var firstId = (await ReadExportDataAsync(first)).GetProperty("exportRequestId").GetGuid();
                var secondId = (await ReadExportDataAsync(second)).GetProperty("exportRequestId").GetGuid();

                await using (var detached = host.Services.CreateAsyncScope())
                {
                    var runner = detached.ServiceProvider.GetRequiredService<FeedbackExportSessionWorkRunner>();
                    Assert.False((await runner.RunSingleAsync(firstId, TimeSpan.FromMinutes(2), 3,
                        CancellationToken.None)).IsSuccess);
                    Assert.False((await runner.RunPageAsync(firstId, TimeSpan.FromMinutes(2), 3, null, 1,
                        CancellationToken.None)).IsSuccess);
                }

                using var wrongSingle = await PostAsync(host.Client,
                    $"/fixture/feedback-exports/{Guid.NewGuid():D}/attempt", "observed-wrong-single");
                using var wrongPage = await PostAsync(host.Client,
                    $"/fixture/feedback-exports/{Guid.NewGuid():D}/session-work", "observed-wrong-page");
                Assert.Equal(HttpStatusCode.NotFound, wrongSingle.StatusCode);
                Assert.Equal(HttpStatusCode.NotFound, wrongPage.StatusCode);
                Assert.Empty(observed.Attempts);
                Assert.Empty(observed.Pages);

                var attemptRoute = $"/fixture/feedback-exports/{firstId:D}/attempt";
                using var attempt = await PostAsync(host.Client, attemptRoute, "observed-exact");
                using var replay = await PostAsync(host.Client, attemptRoute, "observed-replay");
                Assert.Equal(HttpStatusCode.NoContent, attempt.StatusCode);
                Assert.Equal(HttpStatusCode.Conflict, replay.StatusCode);
                FeedbackExportAttemptOutcome[] expectedReplayOutcomes = [FeedbackExportAttemptOutcome.Ready, FeedbackExportAttemptOutcome.NoEligibleWork];
                Assert.Equal(expectedReplayOutcomes,
                    observed.Attempts.ToArray());
                Assert.Empty(observed.Pages);
                await AssertExportStatusAsync(host.Client, $"/api/v1/core/presentation-feedback-exports/{secondId:D}", "queued", 0);

                using var page = await PostAsync(host.Client,
                    $"/fixture/feedback-exports/{secondId:D}/session-work", "observed-paged");
                await AssertSessionWorkReceiptAsync(page, selected: 1, ready: 1, pages: 2);
                Assert.Equal(2, observed.Attempts.Count);
                var pages = observed.Pages.ToArray();
                Assert.Equal(2, pages.Length);
                Assert.Equal(1, pages[0].SelectedCount);
                Assert.Equal(1, pages[0].ReadyCount);
                Assert.Null(pages[0].Continuation);
                Assert.Equal(default(FeedbackExportWorkPageResult), pages[1]);
                await AssertExportStatusAsync(host.Client, $"/api/v1/core/presentation-feedback-exports/{firstId:D}", "ready", 1);
                await AssertExportStatusAsync(host.Client, $"/api/v1/core/presentation-feedback-exports/{secondId:D}", "ready", 1);

                await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                Assert.Equal(8, await db.Set<SurveyFeedbackExportArtifactReservation>().CountAsync());
                Assert.Empty(await db.Set<SurveyFeedbackExportStoredGrant>().ToArrayAsync());
                Assert.Empty(await db.Set<SurveyFeedbackExportGrant>().ToArrayAsync());
            });

    private sealed class RequestReceiptObservations : IFeedbackExportRequestObservations
    {
        public ConcurrentQueue<FeedbackExportAttemptOutcome> Attempts { get; } = new();
        public ConcurrentQueue<FeedbackExportWorkPageResult> Pages { get; } = new();

        public void RecordAttempt(FeedbackExportAttemptOutcome outcome) => Attempts.Enqueue(outcome);

        public void RecordWorkPage(FeedbackExportWorkPageResult result) => Pages.Enqueue(result);
    }
}
