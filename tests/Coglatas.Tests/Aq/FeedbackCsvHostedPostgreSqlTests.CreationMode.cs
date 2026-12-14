using System.Net;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Infrastructure.Persistence.SurveyFeedback;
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
    public Task CompatibleLegacyCreationStillProcessesExistingDurableRequests() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var host = await AdmissionHost.CreateAsync(database, environmentName: "Test",
                    enableDurableFeedbackExports: true, configureFixture: app =>
                    {
                        MapExistingDurableRequestFixture(app);
                        MapExportAttempt(app);
                    }, feedbackExportCreationMode: FeedbackExportCreationMode.Legacy);
                var (project, activity) = await AqPostgreSqlScenario.SeedEventAsync(database, host);
                var (presentationId, _) = await SeedAsync(database, host, project, activity);
                await host.LoginAsync();
                await using (var scope = host.Services.CreateAsyncScope())
                {
                    Assert.Null(scope.ServiceProvider.GetService<IFeedbackExportEnrollment>());
                    Assert.NotNull(scope.ServiceProvider.GetRequiredService<FeedbackExportRequestRuntime>());
                }

                var request = new FeedbackCsvRequest("detail", ["questionLabel", "answerValue"]);
                var create = $"/api/v1/core/presentations/{presentationId:D}/feedback-export";
                const string existingKey = "compatible-existing-durable";
                // Seed a preexisting-mode request using the real protected create
                // service and enrollment adapter, solely in this disposable fixture.
                using var existing = await PostAsync(host.Client,
                    $"/fixture/existing-feedback-exports/{presentationId:D}", existingKey, request);
                Assert.Equal(HttpStatusCode.Accepted, existing.StatusCode);
                var data = await ReadExportDataAsync(existing);
                Assert.Equal("durable", data.GetProperty("execution").GetString());
                var durableId = data.GetProperty("exportRequestId").GetGuid();
                var durableRoute = $"/api/v1/core/presentation-feedback-exports/{durableId:D}";
                await AssertExportStatusAsync(host.Client, durableRoute, "queued", 0);

                // The existing distinct creation fingerprints remain authoritative.
                // Changing mode cannot turn an old durable key into a new legacy request.
                using var changedModeReplay = await PostAsync(host.Client, create, existingKey, request);
                Assert.Equal(HttpStatusCode.Conflict, changedModeReplay.StatusCode);
                Assert.Contains("IdempotencyConflict", await changedModeReplay.Content.ReadAsStringAsync());

                const string legacyKey = "compatible-new-legacy";
                using var legacy = await PostAsync(host.Client, create, legacyKey, request);
                using var replay = await PostAsync(host.Client, create, legacyKey, request);
                Assert.Equal(HttpStatusCode.Accepted, legacy.StatusCode);
                Assert.Equal(HttpStatusCode.Accepted, replay.StatusCode);
                Assert.Equal(await legacy.Content.ReadAsStringAsync(), await replay.Content.ReadAsStringAsync());
                var legacyData = await ReadExportDataAsync(legacy);
                Assert.False(legacyData.TryGetProperty("execution", out _));
                var legacyId = legacyData.GetProperty("exportRequestId").GetGuid();
                Assert.NotEqual(durableId, legacyId);
                using (var legacyStatus = await host.Client.GetAsync($"/api/v1/core/presentation-feedback-exports/{legacyId:D}"))
                {
                    Assert.Equal(HttpStatusCode.OK, legacyStatus.StatusCode);
                    Assert.Equal("ready", (await ReadExportDataAsync(legacyStatus)).GetProperty("state").GetString());
                }

                using var attempt = await PostAsync(host.Client,
                    $"/fixture/feedback-exports/{durableId:D}/attempt", "compatible-existing-attempt");
                Assert.Equal(HttpStatusCode.NoContent, attempt.StatusCode);
                await AssertExportStatusAsync(host.Client, durableRoute, "ready", 1);
                using var grant = await PostAsync(host.Client, durableRoute + "/download-grants", "compatible-existing-grant");
                Assert.Equal(HttpStatusCode.Created, grant.StatusCode);
                var grantId = (await ReadExportDataAsync(grant)).GetProperty("grantId").GetGuid();
                using var content = await host.Client.GetAsync(durableRoute + $"/download-grants/{grantId:D}/content");
                Assert.Equal(HttpStatusCode.OK, content.StatusCode);
                Assert.True(content.Headers.CacheControl?.NoStore);
                Assert.Contains("Synthetic question", await content.Content.ReadAsStringAsync());

                await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                var requests = db.Set<SurveyFeedbackExportRequest>().AsNoTracking();
                Assert.Equal(2, await requests.CountAsync());
                Assert.Null(await requests.Where(row => row.Id == legacyId)
                    .Select(row => EF.Property<int?>(row, "ExecutionState")).SingleAsync());
                Assert.Equal((int)SurveyFeedbackExportExecutionState.Ready, await requests.Where(row => row.Id == durableId)
                    .Select(row => EF.Property<int?>(row, "ExecutionState")).SingleAsync());
                var issued = await db.Set<SurveyFeedbackExportStoredGrant>().SingleAsync();
                Assert.Equal(grantId, issued.Id);
                Assert.Equal(durableId, issued.ExportRequestId);
                Assert.Empty(await db.Set<SurveyFeedbackExportGrant>().ToArrayAsync());
                var reservations = await db.Set<SurveyFeedbackExportArtifactReservation>().ToArrayAsync();
                Assert.Equal(4, reservations.Length);
                Assert.All(reservations, row => Assert.Equal(durableId, row.ExportRequestId));
            });

    private static void MapExistingDurableRequestFixture(WebApplication app) =>
        app.MapPost("/fixture/existing-feedback-exports/{id:guid}",
            async (Guid id, FeedbackCsvRequest request, FeedbackCsvService exports, AppDbContext db,
                IClock clock, IAuditLogger audit, HttpContext http, CancellationToken token) =>
            {
                var result = await exports.RequestStoredAsync(id, request, http.Request.Headers["Idempotency-Key"].ToString(),
                    http.TraceIdentifier, new EfFeedbackExportEnrollment(db, clock, audit), token);
                return result.IsSuccess
                    ? Results.Json(new { data = result.Value!.Data }, statusCode: StatusCodes.Status202Accepted)
                    : Results.BadRequest();
            }).RequireAuthorization();
}
