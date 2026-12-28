using System.Net;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;
using AdmissionHost = Coglatas.Tests.PostgreSql.ConversationAdmissionHostedHttpTests.AdmissionHost;

namespace Coglatas.Tests.Aq;

public sealed partial class FeedbackCsvHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task SessionExecutionCannotClaimAQueuedExportAfterResultsStop() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var host = await AdmissionHost.CreateAsync(database, environmentName: "Test",
                    enableDurableFeedbackExports: true, configureFixture: app =>
                    {
                        MapExportAttempt(app);
                        MapSessionWorkRunner(app);
                    });
                var (project, activity) = await AqPostgreSqlScenario.SeedEventAsync(database, host);
                var (presentationId, _) = await SeedAsync(database, host, project, activity);
                await host.LoginAsync();

                var route = $"/api/v1/core/presentations/{presentationId:D}/feedback-export";
                using var queued = await PostAsync(host.Client, route, "session-stop-queued",
                    new FeedbackCsvRequest("detail", ["questionLabel", "answerValue"]));
                Assert.Equal(HttpStatusCode.Accepted, queued.StatusCode);
                var id = (await ReadExportDataAsync(queued)).GetProperty("exportRequestId").GetGuid();
                var status = $"/api/v1/core/presentation-feedback-exports/{id:D}";
                await AssertExportStatusAsync(host.Client, status, "queued", 0);

                var before = await ReadExecutionCheckpointAsync(database, id);
                await using (var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database))
                {
                    var settings = await db.Set<EventFeedbackSettings>().SingleAsync(row => row.EventId == activity.Id);
                    settings.SetResultsStop(settings.VersionNo, true);
                    await db.SaveChangesAsync();
                }

                using var single = await PostAsync(host.Client, $"/fixture/feedback-exports/{id:D}/attempt",
                    "session-stop-single");
                using var page = await PostAsync(host.Client, $"/fixture/feedback-exports/{id:D}/session-work",
                    "session-stop-page");
                using var grant = await PostAsync(host.Client, status + "/download-grants", "session-stop-grant");
                using var current = await host.Client.GetAsync(status);
                Assert.Equal(HttpStatusCode.NotFound, single.StatusCode);
                Assert.Equal(HttpStatusCode.NotFound, page.StatusCode);
                Assert.Equal(HttpStatusCode.NotFound, grant.StatusCode);
                Assert.Equal(HttpStatusCode.NotFound, current.StatusCode);
                AssertExecutionCheckpointUnchanged(before, await ReadExecutionCheckpointAsync(database, id));
                await AssertNoExecutionArtifactsOrGrantsAsync(database);
            });

    [PostgreSqlFact]
    public Task SessionExecutionCannotClaimAQueuedExportAfterItsSourceChanges() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var host = await AdmissionHost.CreateAsync(database, environmentName: "Test",
                    enableDurableFeedbackExports: true, configureFixture: MapExportAttempt);
                var (project, activity) = await AqPostgreSqlScenario.SeedEventAsync(database, host);
                var (presentationId, answerId) = await SeedAsync(database, host, project, activity);
                await host.LoginAsync();

                using var queued = await PostAsync(host.Client,
                    $"/api/v1/core/presentations/{presentationId:D}/feedback-export", "session-source-queued",
                    new FeedbackCsvRequest("detail", ["questionLabel", "answerValue"]));
                Assert.Equal(HttpStatusCode.Accepted, queued.StatusCode);
                var id = (await ReadExportDataAsync(queued)).GetProperty("exportRequestId").GetGuid();
                var status = $"/api/v1/core/presentation-feedback-exports/{id:D}";
                await AssertExportStatusAsync(host.Client, status, "queued", 0);

                var before = await ReadExecutionCheckpointAsync(database, id);
                await using (var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database))
                {
                    var hidden = new AnswerVisibilityDecision
                    {
                        TenantId = host.Tenant.Id,
                        FormSubmissionValueId = answerId
                    };
                    hidden.Decide(true, host.Actor.Id, "Synthetic source change before work", hidden.VersionNo);
                    db.Add(hidden);
                    await db.SaveChangesAsync();
                }

                using var attempt = await PostAsync(host.Client, $"/fixture/feedback-exports/{id:D}/attempt",
                    "session-source-attempt");
                Assert.Equal(HttpStatusCode.Conflict, attempt.StatusCode);
                await AssertExportStatusAsync(host.Client, status, "revoked", 0);
                using var grant = await PostAsync(host.Client, status + "/download-grants", "session-source-grant");
                Assert.Equal(HttpStatusCode.NotFound, grant.StatusCode);
                AssertExecutionCheckpointUnchanged(before, await ReadExecutionCheckpointAsync(database, id));
                await AssertNoExecutionArtifactsOrGrantsAsync(database);
            });

    private static async Task<SessionExecutionCheckpoint> ReadExecutionCheckpointAsync(string database, Guid id)
    {
        await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
        return await db.Set<SurveyFeedbackExportRequest>().AsNoTracking()
            .Where(row => row.Id == id)
            .Select(row => new SessionExecutionCheckpoint(
                EF.Property<int?>(row, "ExecutionState"),
                EF.Property<long?>(row, "ExecutionVersionNo"),
                EF.Property<int?>(row, "ExecutionAttemptCount"),
                EF.Property<Guid?>(row, "ExecutionClaimToken"),
                EF.Property<DateTimeOffset?>(row, "ExecutionClaimExpiresAtUtc"),
                EF.Property<Guid?>(row, "ExecutionCompletedClaimToken")))
            .SingleAsync();
    }

    private static void AssertExecutionCheckpointUnchanged(SessionExecutionCheckpoint before,
        SessionExecutionCheckpoint after)
    {
        Assert.Equal(before.State, after.State);
        Assert.Equal(before.Version, after.Version);
        Assert.Equal(before.Attempts, after.Attempts);
        Assert.Equal(before.Claim, after.Claim);
        Assert.Equal(before.Lease, after.Lease);
        Assert.Equal(before.CompletedClaim, after.CompletedClaim);
    }

    private static async Task AssertNoExecutionArtifactsOrGrantsAsync(string database)
    {
        await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
        Assert.Empty(await db.Set<SurveyFeedbackExportArtifactReservation>().ToArrayAsync());
        Assert.Empty(await db.Set<SurveyFeedbackExportStoredGrant>().ToArrayAsync());
        Assert.Empty(await db.Set<SurveyFeedbackExportGrant>().ToArrayAsync());
    }

    private sealed record SessionExecutionCheckpoint(int? State, long? Version, int? Attempts,
        Guid? Claim, DateTimeOffset? Lease, Guid? CompletedClaim);
}
