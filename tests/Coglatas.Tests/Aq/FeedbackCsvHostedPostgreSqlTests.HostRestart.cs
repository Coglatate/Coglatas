using System.Net;
using Coglatas.Application.Auth;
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
    public Task CompatibleHostRestartPreservesStoredArtifactsAndQueuedWorkWithoutRetainingSessionAuthority() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                // The test, not either HTTP host, owns this exclusive root.
                // Ordinary file storage, cookies and host keys remain private
                // to each independent AdmissionHost instance.
                var root = Directory.CreateDirectory(Path.Combine(Path.GetTempPath(),
                    "aq-compatible-host-restart-" + Guid.NewGuid().ToString("N")));
                try
                {
                    var selection = new FeedbackCsvRequest("detail", ["questionLabel", "answerValue"]);
                    string tenantSlug;
                    string actorEmail;
                    Guid requesterId;
                    Guid presentationId;
                    Guid eventId;
                    Guid readyId;
                    Guid queuedId;
                    Guid grantId;
                    const string originalKey = "restart-ready-request";
                    string[] formats = ["csv", "json", "xlsx", "pdf"];
                    var original = new Dictionary<string, byte[]>(StringComparer.Ordinal);

                    await using (var first = await AdmissionHost.CreateAsync(database,
                        environmentName: "Test", enableDurableFeedbackExports: true,
                        configureFixture: MapExportAttempt, sharedDurableFixtureRoot: root.FullName))
                    {
                        var (project, activity) = await AqPostgreSqlScenario.SeedEventAsync(database, first);
                        (presentationId, _) = await SeedAsync(database, first, project, activity);
                        eventId = activity.Id;
                        tenantSlug = first.Tenant.Slug;
                        actorEmail = first.Actor.Email;
                        requesterId = first.Actor.Id;
                        await first.LoginAsync();
                        var create = $"/api/v1/core/presentations/{presentationId:D}/feedback-export";
                        using var readyRequest = await PostAsync(first.Client, create, originalKey, selection);
                        using var queuedRequest = await PostAsync(first.Client, create, "restart-queued-request", selection);
                        Assert.Equal(HttpStatusCode.Accepted, readyRequest.StatusCode);
                        Assert.Equal(HttpStatusCode.Accepted, queuedRequest.StatusCode);
                        readyId = (await ReadExportDataAsync(readyRequest)).GetProperty("exportRequestId").GetGuid();
                        queuedId = (await ReadExportDataAsync(queuedRequest)).GetProperty("exportRequestId").GetGuid();
                        Assert.NotEqual(readyId, queuedId);

                        using var attempt = await PostAsync(first.Client,
                            $"/fixture/feedback-exports/{readyId:D}/attempt", "restart-initial-attempt");
                        Assert.Equal(HttpStatusCode.NoContent, attempt.StatusCode);
                        var readyRoute = $"/api/v1/core/presentation-feedback-exports/{readyId:D}";
                        var queuedRoute = $"/api/v1/core/presentation-feedback-exports/{queuedId:D}";
                        await AssertExportStatusAsync(first.Client, readyRoute, "ready", 1);
                        await AssertExportStatusAsync(first.Client, queuedRoute, "queued", 0);
                        using var grant = await PostAsync(first.Client, readyRoute + "/download-grants", "restart-initial-grant");
                        Assert.Equal(HttpStatusCode.Created, grant.StatusCode);
                        grantId = (await ReadExportDataAsync(grant)).GetProperty("grantId").GetGuid();

                        foreach (var format in formats)
                        {
                            using var response = await first.Client.GetAsync(
                                readyRoute + $"/download-grants/{grantId:D}/content?format={format}");
                            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
                            Assert.True(response.Headers.CacheControl?.NoStore);
                            original.Add(format, await response.Content.ReadAsByteArrayAsync());
                            Assert.NotEmpty(original[format]);
                        }
                    }

                    // The original host and its service provider have been
                    // disposed. Only database state and the dedicated root survive.
                    Assert.True(root.Exists);
                    await using var second = await AdmissionHost.CreateAsync(database,
                        environmentName: "Test", enableDurableFeedbackExports: true,
                        configureFixture: MapExportAttempt, feedbackExportCreationMode: FeedbackExportCreationMode.Legacy,
                        sharedDurableFixtureRoot: root.FullName);
                    await using (var scope = second.Services.CreateAsyncScope())
                    {
                        Assert.Null(scope.ServiceProvider.GetService<IFeedbackExportEnrollment>());
                        Assert.NotNull(scope.ServiceProvider.GetRequiredService<FeedbackExportRequestRuntime>());
                    }

                    var persistedReady = $"/api/v1/core/presentation-feedback-exports/{readyId:D}";
                    var persistedQueued = $"/api/v1/core/presentation-feedback-exports/{queuedId:D}";
                    var persistedContent = persistedReady + $"/download-grants/{grantId:D}/content";
                    // The new host's own fixture identity belongs to another
                    // tenant and must not acquire access to the persisted export.
                    Assert.NotEqual(requesterId, second.Actor.Id);
                    await second.LoginAsync();
                    using (var denied = await second.Client.GetAsync(persistedContent))
                        Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);

                    // New HTTP client, cookie jar and login. Never transfer the
                    // old cookie, principal, session ID or service scope.
                    using var returningHandler = new HttpClientHandler();
                    returningHandler.CookieContainer = new CookieContainer();
                    returningHandler.AllowAutoRedirect = false;
                    using var returning = new HttpClient(returningHandler, disposeHandler: false);
                    returning.BaseAddress = second.Client.BaseAddress;
                    returning.DefaultRequestHeaders.Add("X-Tenant-Slug", tenantSlug);
                    using (var anonymous = await returning.GetAsync(persistedContent))
                        Assert.Equal(HttpStatusCode.Unauthorized, anonymous.StatusCode);
                    using (var login = await AdmissionHost.PostAsync(returning, "/api/auth/login",
                        new LoginRequest(actorEmail, AdmissionHost.Password)))
                        Assert.Equal(HttpStatusCode.OK, login.StatusCode);

                    await AssertExportStatusAsync(returning, persistedReady, "ready", 1);
                    await AssertExportStatusAsync(returning, persistedQueued, "queued", 0);
                    foreach (var format in formats)
                    {
                        using var response = await returning.GetAsync(persistedContent + $"?format={format}");
                        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
                        Assert.True(response.Headers.CacheControl?.NoStore);
                        Assert.Equal($"presentation-feedback.{format}",
                            response.Content.Headers.ContentDisposition?.FileName?.Trim('"'));
                        Assert.Equal(original[format], await response.Content.ReadAsByteArrayAsync());
                    }

                    // The compatible host creates only legacy requests now,
                    // while retaining the exact stored work path.
                    var legacyCreate = $"/api/v1/core/presentations/{presentationId:D}/feedback-export";
                    using var crossMode = await PostAsync(returning, legacyCreate, originalKey, selection);
                    Assert.Equal(HttpStatusCode.Conflict, crossMode.StatusCode);
                    Assert.Contains("IdempotencyConflict", await crossMode.Content.ReadAsStringAsync());
                    using var legacy = await PostAsync(returning, legacyCreate, "restart-new-legacy", selection);
                    Assert.Equal(HttpStatusCode.Accepted, legacy.StatusCode);
                    var legacyData = await ReadExportDataAsync(legacy);
                    Assert.False(legacyData.TryGetProperty("execution", out _));
                    var legacyId = legacyData.GetProperty("exportRequestId").GetGuid();
                    using var resume = await PostAsync(returning,
                        $"/fixture/feedback-exports/{queuedId:D}/attempt", "restart-resume-queued");
                    Assert.Equal(HttpStatusCode.NoContent, resume.StatusCode);
                    await AssertExportStatusAsync(returning, persistedQueued, "ready", 1);
                    await AssertExportStatusAsync(returning, persistedReady, "ready", 1);

                    await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                    var requests = db.Set<SurveyFeedbackExportRequest>().AsNoTracking();
                    Assert.Equal(3, await requests.CountAsync());
                    Assert.Null(await requests.Where(row => row.Id == legacyId)
                        .Select(row => EF.Property<int?>(row, "ExecutionState")).SingleAsync());
                    Assert.Equal(2, await requests.CountAsync(row =>
                        EF.Property<int?>(row, "ExecutionState") == (int)SurveyFeedbackExportExecutionState.Ready &&
                        EF.Property<int?>(row, "ExecutionAttemptCount") == 1));
                    var storedGrant = await db.Set<SurveyFeedbackExportStoredGrant>().SingleAsync();
                    Assert.Equal(grantId, storedGrant.Id);
                    Assert.Equal(readyId, storedGrant.ExportRequestId);
                    Assert.Empty(await db.Set<SurveyFeedbackExportGrant>().ToArrayAsync());
                    Assert.Equal(4, await db.Set<SurveyFeedbackExportArtifactReservation>().CountAsync(row => row.ExportRequestId == readyId));
                    Assert.Equal(4, await db.Set<SurveyFeedbackExportArtifactReservation>().CountAsync(row => row.ExportRequestId == queuedId));
                    Assert.Equal(8, await db.Set<SurveyFeedbackExportArtifactReservation>().CountAsync());

                    // Neither a persisted grant nor the successful restart
                    // may override a subsequent current result stop.
                    var settings = await db.Set<EventFeedbackSettings>().SingleAsync(row => row.EventId == eventId);
                    settings.SetResultsStop(settings.VersionNo, true);
                    await db.SaveChangesAsync();
                    foreach (var format in formats)
                    {
                        using var denied = await returning.GetAsync(persistedContent + $"?format={format}");
                        Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                        Assert.Null(denied.Content.Headers.ContentDisposition);
                    }
                    using var deniedGrant = await PostAsync(returning, persistedQueued + "/download-grants", "restart-stopped-grant");
                    Assert.Equal(HttpStatusCode.NotFound, deniedGrant.StatusCode);
                    Assert.Equal(1, await db.Set<SurveyFeedbackExportStoredGrant>().CountAsync());
                }
                finally
                {
                    root.Delete(recursive: true);
                }
            });
}
