using System.Net;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Tests.PostgreSql;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using AdmissionHost = Coglatas.Tests.PostgreSql.ConversationAdmissionHostedHttpTests.AdmissionHost;

namespace Coglatas.Tests.Aq;

public sealed partial class FeedbackCsvHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task CompatibleRuntimeKeepsLegacyAndStoredExportGrantsSeparate() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var host = await AdmissionHost.CreateAsync(database, environmentName: "Test",
                    enableDurableFeedbackExports: true, configureFixture: app =>
                    {
                        MapLegacyExportCreate(app);
                        MapExportAttempt(app);
                    });
                var (project, activity) = await AqPostgreSqlScenario.SeedEventAsync(database, host);
                var (presentationId, _) = await SeedAsync(database, host, project, activity);
                await host.LoginAsync();

                var request = new FeedbackCsvRequest("detail", ["questionLabel", "answerValue"]);
                using var legacy = await PostAsync(host.Client, $"/fixture/legacy-feedback-exports/{presentationId:D}",
                    "mixed-runtime-legacy", request);
                using var durable = await PostAsync(host.Client, $"/api/v1/core/presentations/{presentationId:D}/feedback-export",
                    "mixed-runtime-durable", request);
                Assert.Equal(HttpStatusCode.Accepted, legacy.StatusCode);
                Assert.Equal(HttpStatusCode.Accepted, durable.StatusCode);
                var legacyId = (await ReadExportDataAsync(legacy)).GetProperty("exportRequestId").GetGuid();
                var durableId = (await ReadExportDataAsync(durable)).GetProperty("exportRequestId").GetGuid();
                Assert.NotEqual(legacyId, durableId);
                var legacyRoute = $"/api/v1/core/presentation-feedback-exports/{legacyId:D}";
                var durableRoute = $"/api/v1/core/presentation-feedback-exports/{durableId:D}";

                using (var status = await host.Client.GetAsync(legacyRoute))
                {
                    Assert.Equal(HttpStatusCode.OK, status.StatusCode);
                    Assert.Equal("ready", (await ReadExportDataAsync(status)).GetProperty("state").GetString());
                }
                await AssertExportStatusAsync(host.Client, durableRoute, "queued", 0);

                using var legacyAttempt = await PostAsync(host.Client,
                    $"/fixture/feedback-exports/{legacyId:D}/attempt", "mixed-runtime-legacy-attempt");
                Assert.Equal(HttpStatusCode.NotFound, legacyAttempt.StatusCode);
                using var cancelLegacy = await PostAsync(host.Client, legacyRoute + "/cancel", "mixed-runtime-legacy-cancel");
                Assert.Equal(HttpStatusCode.NotFound, cancelLegacy.StatusCode);

                using var legacyGrant = await PostAsync(host.Client, legacyRoute + "/download-grants", "mixed-runtime-legacy-grant");
                Assert.Equal(HttpStatusCode.Created, legacyGrant.StatusCode);
                var legacyGrantId = (await ReadExportDataAsync(legacyGrant)).GetProperty("grantId").GetGuid();

                using var earlyGrant = await PostAsync(host.Client, durableRoute + "/download-grants", "mixed-runtime-durable-early");
                Assert.Equal(HttpStatusCode.NotFound, earlyGrant.StatusCode);

                using var attempt = await PostAsync(host.Client,
                    $"/fixture/feedback-exports/{durableId:D}/attempt", "mixed-runtime-durable-attempt");
                Assert.Equal(HttpStatusCode.NoContent, attempt.StatusCode);
                await AssertExportStatusAsync(host.Client, durableRoute, "ready", 1);
                using var durableGrant = await PostAsync(host.Client, durableRoute + "/download-grants", "mixed-runtime-durable-grant");
                Assert.Equal(HttpStatusCode.Created, durableGrant.StatusCode);
                var durableGrantId = (await ReadExportDataAsync(durableGrant)).GetProperty("grantId").GetGuid();
                Assert.NotEqual(legacyGrantId, durableGrantId);

                foreach (var format in new[] { "csv", "json", "xlsx", "pdf" })
                {
                    using var legacyRead = await host.Client.GetAsync(
                        legacyRoute + $"/download-grants/{legacyGrantId:D}/content?format={format}");
                    using var durableRead = await host.Client.GetAsync(
                        durableRoute + $"/download-grants/{durableGrantId:D}/content?format={format}");
                    Assert.Equal(HttpStatusCode.OK, legacyRead.StatusCode);
                    Assert.Equal(HttpStatusCode.OK, durableRead.StatusCode);
                    Assert.True(legacyRead.Headers.CacheControl?.NoStore);
                    Assert.True(durableRead.Headers.CacheControl?.NoStore);
                    Assert.Equal($"presentation-feedback.{format}", legacyRead.Content.Headers.ContentDisposition?.FileName?.Trim('"'));
                    Assert.Equal($"presentation-feedback.{format}", durableRead.Content.Headers.ContentDisposition?.FileName?.Trim('"'));

                    using var swappedLegacy = await host.Client.GetAsync(
                        legacyRoute + $"/download-grants/{durableGrantId:D}/content?format={format}");
                    using var swappedDurable = await host.Client.GetAsync(
                        durableRoute + $"/download-grants/{legacyGrantId:D}/content?format={format}");
                    Assert.Equal(HttpStatusCode.NotFound, swappedLegacy.StatusCode);
                    Assert.Equal(HttpStatusCode.NotFound, swappedDurable.StatusCode);
                }

                await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                var requests = db.Set<SurveyFeedbackExportRequest>().AsNoTracking();
                Assert.Equal(2, await requests.CountAsync());
                Assert.Null(await requests.Where(row => row.Id == legacyId)
                    .Select(row => EF.Property<int?>(row, "ExecutionState")).SingleAsync());
                Assert.Null(await requests.Where(row => row.Id == legacyId)
                    .Select(row => EF.Property<int?>(row, "ExecutionAttemptCount")).SingleAsync());
                Assert.Equal((int)SurveyFeedbackExportExecutionState.Ready, await requests.Where(row => row.Id == durableId)
                    .Select(row => EF.Property<int?>(row, "ExecutionState")).SingleAsync());
                Assert.Equal(1, await requests.Where(row => row.Id == durableId)
                    .Select(row => EF.Property<int?>(row, "ExecutionAttemptCount")).SingleAsync());

                var legacyRow = await db.Set<SurveyFeedbackExportGrant>().SingleAsync();
                Assert.Equal(legacyGrantId, legacyRow.Id);
                Assert.Equal(legacyId, legacyRow.ExportRequestId);
                var storedRow = await db.Set<SurveyFeedbackExportStoredGrant>().SingleAsync();
                Assert.Equal(durableGrantId, storedRow.Id);
                Assert.Equal(durableId, storedRow.ExportRequestId);
                var reservations = await db.Set<SurveyFeedbackExportArtifactReservation>().ToArrayAsync();
                Assert.Equal(4, reservations.Length);
                Assert.All(reservations, row => Assert.Equal(durableId, row.ExportRequestId));
            });

    private static void MapLegacyExportCreate(WebApplication app) =>
        app.MapPost("/fixture/legacy-feedback-exports/{id:guid}",
            async (Guid id, FeedbackCsvRequest request, FeedbackCsvService exports, HttpContext http, CancellationToken token) =>
            {
                var result = await exports.RequestAsync(id, request, http.Request.Headers["Idempotency-Key"].ToString(),
                    http.TraceIdentifier, token);
                return result.IsSuccess
                    ? Results.Json(new { data = result.Value!.Data }, statusCode: StatusCodes.Status202Accepted)
                    : Results.BadRequest();
            }).RequireAuthorization();
}
