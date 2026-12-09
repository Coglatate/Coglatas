using System.IO.Compression;
using System.Net;
using System.Text;
using System.Text.Json;
using System.Xml.Linq;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Common.Tenancy;
using Coglatas.Application.Security.Redaction;
using Coglatas.Application.SurveyFeedback;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Infrastructure.Files;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Infrastructure.Persistence.SurveyFeedback;
using Coglatas.Tests.PostgreSql;
using Coglatas.Web.Configuration;
using Coglatas.Web.Controllers;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using AdmissionHost = Coglatas.Tests.PostgreSql.ConversationAdmissionHostedHttpTests.AdmissionHost;

namespace Coglatas.Tests.Aq;

[Trait("Feature", "AQ")]
[Trait("Category", "PostgreSQLIntegration")]
public sealed class FeedbackCsvHostedPostgreSqlTests
{
    private const string XlsxMediaType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

    [PostgreSqlFact]
    public Task CsvRequestReplayAndScopedGrantDeliverOnlyCurrentVisibleFeedback() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var (presentationId, answerId) = await SeedAsync(database, host, project, activity);
            var requestRoute = $"/api/v1/core/presentations/{presentationId:D}/feedback-export";
            await host.LoginAsync();

            var requestedFields = new FeedbackCsvRequest("detail", ["questionLabel", "answerValue"]);
            using var first = await PostAsync(host.Client, requestRoute, "native-csv-request", requestedFields);
            using var replay = await PostAsync(host.Client, requestRoute, "native-csv-request", requestedFields);
            Assert.Equal(HttpStatusCode.Accepted, first.StatusCode);
            Assert.Equal(HttpStatusCode.Accepted, replay.StatusCode);
            Assert.Equal(await first.Content.ReadAsStringAsync(), await replay.Content.ReadAsStringAsync());
            using var request = JsonDocument.Parse(await first.Content.ReadAsStringAsync());
            var queued = request.RootElement.GetProperty("data");
            Assert.Equal("queued", queued.GetProperty("state").GetString());
            var requestId = queued.GetProperty("exportRequestId").GetGuid();
            var statusRoute = $"/api/v1/core/presentation-feedback-exports/{requestId:D}";

            using var ready = await host.Client.GetAsync(statusRoute);
            Assert.Equal(HttpStatusCode.OK, ready.StatusCode);
            using var status = JsonDocument.Parse(await ready.Content.ReadAsStringAsync());
            Assert.Equal("ready", status.RootElement.GetProperty("data").GetProperty("state").GetString());
            Assert.True(ready.Headers.CacheControl!.NoStore);

            using var grantResponse = await PostAsync(host.Client, statusRoute + "/download-grants", "native-csv-grant");
            Assert.Equal(HttpStatusCode.Created, grantResponse.StatusCode);
            using var grant = JsonDocument.Parse(await grantResponse.Content.ReadAsStringAsync());
            var grantId = grant.RootElement.GetProperty("data").GetProperty("grantId").GetGuid();
            var delivery = statusRoute + $"/download-grants/{grantId:D}/content";

            using var csv = await host.Client.GetAsync(delivery);
            Assert.Equal(HttpStatusCode.OK, csv.StatusCode);
            Assert.Equal("text/csv", csv.Content.Headers.ContentType!.MediaType);
            Assert.True(csv.Headers.CacheControl!.NoStore);
            Assert.Contains("\"Synthetic question\",\"'=fictional input\"", await csv.Content.ReadAsStringAsync());

            using var json = await host.Client.GetAsync(delivery + "?format=json");
            Assert.Equal(HttpStatusCode.OK, json.StatusCode);
            Assert.Equal("application/json", json.Content.Headers.ContentType!.MediaType);
            Assert.Equal("presentation-feedback.json", json.Content.Headers.ContentDisposition!.FileName!.Trim('"'));
            Assert.True(json.Headers.CacheControl!.NoStore);
            using var package = JsonDocument.Parse(await json.Content.ReadAsStringAsync());
            var exportRow = Assert.Single(package.RootElement.GetProperty("rows").EnumerateArray());
            Assert.Equal("Synthetic question", exportRow.GetProperty("questionLabel").GetString());
            Assert.Equal("=fictional input", exportRow.GetProperty("answerValue").GetString());

            using var spreadsheet = await host.Client.GetAsync(delivery + "?format=xlsx");
            Assert.Equal(HttpStatusCode.OK, spreadsheet.StatusCode);
            Assert.Equal(XlsxMediaType, spreadsheet.Content.Headers.ContentType!.MediaType);
            Assert.Equal("presentation-feedback.xlsx", spreadsheet.Content.Headers.ContentDisposition!.FileName!.Trim('"'));
            Assert.True(spreadsheet.Headers.CacheControl!.NoStore);
            using var spreadsheetBytes = new MemoryStream(await spreadsheet.Content.ReadAsByteArrayAsync());
            using var workbook = new ZipArchive(spreadsheetBytes);
            using var sheet = workbook.GetEntry("xl/worksheets/sheet1.xml")!.Open();
            var document = XDocument.Load(sheet);
            XNamespace x = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
            Assert.Empty(document.Descendants(x + "f"));
            Assert.Contains(document.Descendants(x + "t"), value => value.Value == "=fictional input");

            using var pdf = await host.Client.GetAsync(delivery + "?format=pdf");
            Assert.Equal(HttpStatusCode.OK, pdf.StatusCode);
            Assert.Equal("application/pdf", pdf.Content.Headers.ContentType!.MediaType);
            Assert.Equal("presentation-feedback.pdf", pdf.Content.Headers.ContentDisposition!.FileName!.Trim('"'));
            Assert.True(pdf.Headers.CacheControl!.NoStore);
            var pdfText = Encoding.ASCII.GetString(await pdf.Content.ReadAsByteArrayAsync());
            Assert.StartsWith("%PDF-1.4", pdfText);
            Assert.Contains(Convert.ToHexString(Encoding.BigEndianUnicode.GetBytes("=fictional input")), pdfText);

            using var unsupportedFormat = await host.Client.GetAsync(delivery + "?format=xml");
            Assert.Equal(HttpStatusCode.BadRequest, unsupportedFormat.StatusCode);

            await using (var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database))
            {
                var export = await db.Set<SurveyFeedbackExportRequest>().SingleAsync();
                Assert.Equal(requestId, export.Id);
                Assert.Equal(host.Actor.Id, export.RequesterId);
                var issued = await db.Set<SurveyFeedbackExportGrant>().SingleAsync();
                Assert.Equal(grantId, issued.Id);
                Assert.Equal(host.Actor.Id, issued.RecipientUserId);

                var hidden = new AnswerVisibilityDecision { TenantId = host.Tenant.Id, FormSubmissionValueId = answerId };
                hidden.Decide(true, host.Actor.Id, "Synthetic hide after package grant", hidden.VersionNo);
                db.Add(hidden);
                await db.SaveChangesAsync();
            }

            using var stale = await host.Client.GetAsync(delivery);
            Assert.Equal(HttpStatusCode.Gone, stale.StatusCode);
            var error = await stale.Content.ReadAsStringAsync();
            Assert.Contains("ExportExpired", error);
            Assert.DoesNotContain("fictional input", error);

            using var staleJson = await host.Client.GetAsync(delivery + "?format=json");
            Assert.Equal(HttpStatusCode.Gone, staleJson.StatusCode);
            Assert.DoesNotContain("fictional input", await staleJson.Content.ReadAsStringAsync());
            using var staleWorkbook = await host.Client.GetAsync(delivery + "?format=xlsx");
            Assert.Equal(HttpStatusCode.Gone, staleWorkbook.StatusCode);
            using var stalePdf = await host.Client.GetAsync(delivery + "?format=pdf");
            Assert.Equal(HttpStatusCode.Gone, stalePdf.StatusCode);
            Assert.NotEqual("application/pdf", stalePdf.Content.Headers.ContentType?.MediaType);
        });

    [PostgreSqlFact]
    public Task PresenterDownloadsOnlyAggregateAndAResultStopDeniesTheIssuedGrant() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var (presentationId, _) = await SeedAsync(database, host, project, activity, PresentationParticipantRole.Presenter,
                numeric: true);
            var requestRoute = $"/api/v1/core/presentations/{presentationId:D}/feedback-export";
            await host.LoginAsync();

            using (var denied = await PostAsync(host.Client, requestRoute, "presenter-detail-denied",
                       new FeedbackCsvRequest("detail", ["answerValue"])))
                Assert.Equal(HttpStatusCode.Forbidden, denied.StatusCode);

            using var summaryResponse = await host.Client.GetAsync($"/api/v1/core/presentations/{presentationId:D}/feedback-summary");
            Assert.Equal(HttpStatusCode.OK, summaryResponse.StatusCode);
            using var summary = JsonDocument.Parse(await summaryResponse.Content.ReadAsStringAsync());
            var question = Assert.Single(summary.RootElement.GetProperty("data").GetProperty("questions").EnumerateArray());
            var statistics = question.GetProperty("statistics");
            Assert.Equal("rating", question.GetProperty("fieldKey").GetString());
            Assert.Equal("17", statistics.GetProperty("median").GetString());
            Assert.Equal(0, statistics.GetProperty("populationStandardDeviation").GetDouble());

            using var queued = await PostAsync(host.Client, requestRoute, "presenter-aggregate",
                new FeedbackCsvRequest("aggregate", ["questionKey", "questionLabel", "responseCount", "eligibleDenominator",
                    "choiceKey", "choiceLabel", "choiceCount", "numericMean", "numericMedian", "numericModes",
                    "numericLowerQuartile", "numericUpperQuartile", "populationStdDev", "numericFrequencies"]));
            Assert.Equal(HttpStatusCode.Accepted, queued.StatusCode);
            using var queue = JsonDocument.Parse(await queued.Content.ReadAsStringAsync());
            var requestId = queue.RootElement.GetProperty("data").GetProperty("exportRequestId").GetGuid();
            var statusRoute = $"/api/v1/core/presentation-feedback-exports/{requestId:D}";

            using var issued = await PostAsync(host.Client, statusRoute + "/download-grants", "presenter-aggregate-grant");
            Assert.Equal(HttpStatusCode.Created, issued.StatusCode);
            using var grant = JsonDocument.Parse(await issued.Content.ReadAsStringAsync());
            var grantId = grant.RootElement.GetProperty("data").GetProperty("grantId").GetGuid();
            var delivery = statusRoute + $"/download-grants/{grantId:D}/content";
            using (var downloaded = await host.Client.GetAsync(delivery))
            {
                Assert.Equal(HttpStatusCode.OK, downloaded.StatusCode);
                Assert.Equal("text/csv", downloaded.Content.Headers.ContentType!.MediaType);
                Assert.Contains("\"rating\",\"Synthetic question\",\"1\",\"1\"", await downloaded.Content.ReadAsStringAsync());
            }
            using (var downloaded = await host.Client.GetAsync(delivery + "?format=json"))
            {
                Assert.Equal(HttpStatusCode.OK, downloaded.StatusCode);
                using var json = JsonDocument.Parse(await downloaded.Content.ReadAsStringAsync());
                var row = Assert.Single(json.RootElement.GetProperty("rows").EnumerateArray());
                Assert.Equal(statistics.GetProperty("mean").GetString(), row.GetProperty("numericMean").GetRawText());
                Assert.Equal(statistics.GetProperty("median").GetString(), row.GetProperty("numericMedian").GetRawText());
                Assert.Equal(statistics.GetProperty("lowerQuartile").GetString(), row.GetProperty("numericLowerQuartile").GetRawText());
                Assert.Equal(statistics.GetProperty("upperQuartile").GetString(), row.GetProperty("numericUpperQuartile").GetRawText());
                Assert.Equal(statistics.GetProperty("populationStandardDeviation").GetDouble(),
                    row.GetProperty("populationStdDev").GetDouble());
                var summaryMode = Assert.Single(statistics.GetProperty("modes").EnumerateArray());
                var exportMode = Assert.Single(row.GetProperty("numericModes").EnumerateArray());
                Assert.Equal(summaryMode.GetString(), exportMode.GetRawText());
                var summaryFrequency = Assert.Single(statistics.GetProperty("frequencies").EnumerateArray());
                var exportFrequency = Assert.Single(row.GetProperty("numericFrequencies").EnumerateArray());
                Assert.Equal(summaryFrequency.GetProperty("value").GetString(), exportFrequency.GetProperty("value").GetRawText());
                Assert.Equal(summaryFrequency.GetProperty("responses").GetInt32(), exportFrequency.GetProperty("responses").GetInt32());
            }
            using (var downloaded = await host.Client.GetAsync(delivery + "?format=xlsx"))
            {
                Assert.Equal(HttpStatusCode.OK, downloaded.StatusCode);
                Assert.Equal(XlsxMediaType, downloaded.Content.Headers.ContentType!.MediaType);
                using var content = new MemoryStream(await downloaded.Content.ReadAsByteArrayAsync());
                using var workbook = new ZipArchive(content);
                using var sheet = workbook.GetEntry("xl/worksheets/sheet1.xml")!.Open();
                XNamespace x = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
                var cells = XDocument.Load(sheet).Descendants(x + "c").ToDictionary(cell => cell.Attribute("r")!.Value);
                Assert.Equal("numericMedian", cells["I1"].Value);
                Assert.Equal(statistics.GetProperty("median").GetString(), cells["I2"].Element(x + "v")?.Value);
            }
            using (var downloaded = await host.Client.GetAsync(delivery + "?format=pdf"))
            {
                Assert.Equal(HttpStatusCode.OK, downloaded.StatusCode);
                Assert.Equal("application/pdf", downloaded.Content.Headers.ContentType!.MediaType);
                var pdfText = Encoding.ASCII.GetString(await downloaded.Content.ReadAsByteArrayAsync());
                var encodedMedian = Convert.ToHexString(Encoding.BigEndianUnicode.GetBytes(statistics.GetProperty("median").GetString()!));
                Assert.Contains($"<{encodedMedian}>", pdfText);
            }

            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var settings = await db.Set<EventFeedbackSettings>().SingleAsync(row => row.EventId == activity.Id);
            settings.SetResultsStop(settings.VersionNo, true);
            await db.SaveChangesAsync();
            using var stopped = await host.Client.GetAsync(delivery);
            Assert.Equal(HttpStatusCode.NotFound, stopped.StatusCode);
            Assert.NotEqual("text/csv", stopped.Content.Headers.ContentType?.MediaType);
            using var stoppedJson = await host.Client.GetAsync(delivery + "?format=json");
            Assert.Equal(HttpStatusCode.NotFound, stoppedJson.StatusCode);
            using var stoppedWorkbook = await host.Client.GetAsync(delivery + "?format=xlsx");
            Assert.Equal(HttpStatusCode.NotFound, stoppedWorkbook.StatusCode);
            Assert.NotEqual(XlsxMediaType, stoppedWorkbook.Content.Headers.ContentType?.MediaType);
            using var stoppedPdf = await host.Client.GetAsync(delivery + "?format=pdf");
            Assert.Equal(HttpStatusCode.NotFound, stoppedPdf.StatusCode);
            Assert.NotEqual("application/pdf", stoppedPdf.Content.Headers.ContentType?.MediaType);
        });

    [PostgreSqlFact]
    public Task InactiveBuildStagesAnAuthorizedRequestWithoutSessionImpersonationOrReadyPublication() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var (presentationId, answerId) = await SeedAsync(database, host, project, activity);
            var key = await RequestBuildAsync(host, presentationId, "synthetic-build-stage");
            var root = Directory.CreateTempSubdirectory("coglatas-aq-build-");
            try
            {
                await using var scope = host.Services.CreateAsyncScope();
                var services = scope.ServiceProvider;
                services.GetRequiredService<CurrentTenantService>().SetTenant(host.Tenant.Id, host.Tenant.Slug);
                Assert.False(services.GetRequiredService<ICurrentUser>().IsAuthenticated);
                var db = services.GetRequiredService<AppDbContext>();
                var clock = services.GetRequiredService<IClock>();
                var redaction = services.GetRequiredService<IRedactionService>();
                var authority = BuildAuthority(services);
                var executions = new EfFeedbackExportExecutionStore(db, clock);
                var reservations = new EfFeedbackExportReservationStore(db, clock);
                var provider = new LocalFileStorageService(Options.Create(new FileStorageOptions { RootPath = root.FullName }));
                var storage = new FeedbackExportArtifactStorage(provider, clock);
                var worker = new FeedbackExportBuildProcessor(executions, reservations, authority,
                    new FeedbackExportArtifactRenderer(redaction, clock), storage, clock);

                Assert.Null(await executions.ReadAsync(key, CancellationToken.None));
                var queued = Assert.IsType<SurveyFeedbackExportExecution>(
                    await executions.TryQueueAsync(key, CancellationToken.None));
                var denied = await worker.TryStageAsync(key with { RequesterId = Guid.NewGuid() },
                    queued.VersionNo, CancellationToken.None);
                Assert.Equal(FeedbackExportBuildOutcome.AuthorityOrSourceRejected, denied.Outcome);
                Assert.Empty(root.EnumerateFiles("*", SearchOption.AllDirectories));

                var staged = await worker.TryStageAsync(key, queued.VersionNo, CancellationToken.None);
                Assert.Equal(FeedbackExportBuildOutcome.StagedAwaitingCompletion, staged.Outcome);
                var current = Assert.IsType<SurveyFeedbackExportExecution>(await executions.ReadAsync(key, CancellationToken.None));
                Assert.Equal(SurveyFeedbackExportExecutionState.Building, current.State);
                Assert.Equal(staged.ExecutionVersionNo, current.VersionNo);
                Assert.Equal(staged.ClaimToken, current.ClaimToken);
                Assert.Null(current.CompletedClaimToken);
                Assert.Empty(current.Artifacts);
                var manifest = await reservations.ReadAsync(key, current.ClaimToken!.Value, CancellationToken.None);
                Assert.Equal(4, manifest.Count);
                Assert.Equal(4, root.EnumerateFiles("*", SearchOption.AllDirectories).Count());
                Assert.True((await storage.VerifyReservedAsync(current, current.ClaimToken.Value, manifest,
                    CancellationToken.None)).IsSuccess);
                Assert.False((await storage.ReadReadyAsync(current, SurveyFeedbackExportArtifactFormat.Csv,
                    CancellationToken.None)).IsSuccess);

                // A successful staged attempt is not durable delivery
                // authority. A later visibility decision invalidates its source.
                await using (var update = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database))
                {
                    var hidden = new AnswerVisibilityDecision { TenantId = key.TenantId, FormSubmissionValueId = answerId };
                    hidden.Decide(true, key.RequesterId, "Synthetic visibility change after staging", hidden.VersionNo);
                    update.Add(hidden);
                    await update.SaveChangesAsync();
                }
                var invalidated = await authority.ResolveAsync(key, CancellationToken.None);
                Assert.False(invalidated.IsSuccess);
                Assert.Null(invalidated.Value);
                Assert.Equal("ExportExpired", invalidated.ErrorDetail!.Code);
                var completion = new EfFeedbackExportCompletionStore(db, clock, storage, authority);
                Assert.Null(await completion.TryCompleteAsync(key, current.VersionNo, current.ClaimToken.Value,
                    CancellationToken.None));
                var deniedState = Assert.IsType<SurveyFeedbackExportExecution>(
                    await executions.ReadAsync(key, CancellationToken.None));
                Assert.Equal(current.VersionNo, deniedState.VersionNo);
                Assert.Equal(SurveyFeedbackExportExecutionState.Building, deniedState.State);
                Assert.Equal(0, await db.AuditLogs.CountAsync(row => row.EntityId == key.ExportRequestId &&
                    row.Action == "SurveyFeedbackExportCompleted"));
                Assert.Equal(manifest.ToArray(), (await reservations.ReadAsync(key, current.ClaimToken.Value,
                    CancellationToken.None)).ToArray());
            }
            finally
            {
                root.Delete(recursive: true);
            }
        });

    [PostgreSqlFact]
    public Task RevokedBuildCapabilityRejectsQueuedRequestBeforeClaimOrStorage() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var (presentationId, _) = await SeedAsync(database, host, project, activity);
            var key = await RequestBuildAsync(host, presentationId, "synthetic-build-revoked");
            var root = Directory.CreateTempSubdirectory("coglatas-aq-build-denied-");
            try
            {
                await using var scope = host.Services.CreateAsyncScope();
                var services = scope.ServiceProvider;
                services.GetRequiredService<CurrentTenantService>().SetTenant(host.Tenant.Id, host.Tenant.Slug);
                var db = services.GetRequiredService<AppDbContext>();
                var clock = services.GetRequiredService<IClock>();
                var redaction = services.GetRequiredService<IRedactionService>();
                var authority = BuildAuthority(services);
                var executions = new EfFeedbackExportExecutionStore(db, clock);
                var reservations = new EfFeedbackExportReservationStore(db, clock);
                var provider = new LocalFileStorageService(Options.Create(new FileStorageOptions { RootPath = root.FullName }));
                var storage = new FeedbackExportArtifactStorage(provider, clock);
                var worker = new FeedbackExportBuildProcessor(executions, reservations, authority,
                    new FeedbackExportArtifactRenderer(redaction, clock), storage, clock);
                Assert.True((await authority.ResolveAsync(key, CancellationToken.None)).IsSuccess);
                var queued = Assert.IsType<SurveyFeedbackExportExecution>(
                    await executions.TryQueueAsync(key, CancellationToken.None));

                await using (var update = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database))
                {
                    var grant = await update.Set<CapabilityGrant>().SingleAsync(row =>
                        row.TenantId == key.TenantId && row.SubjectUserId == key.RequesterId &&
                        row.ScopeId == project.WorkspaceId && row.CapabilityKey == "feedback.export.detail");
                    grant.RevokedAt = clock.UtcNow;
                    ++grant.VersionNo;
                    await update.SaveChangesAsync();
                }

                var rejected = await worker.TryStageAsync(key, queued.VersionNo, CancellationToken.None);
                Assert.Equal(FeedbackExportBuildOutcome.AuthorityOrSourceRejected, rejected.Outcome);
                Assert.Null(rejected.ClaimToken);
                var current = Assert.IsType<SurveyFeedbackExportExecution>(await executions.ReadAsync(key, CancellationToken.None));
                Assert.Equal(queued.VersionNo, current.VersionNo);
                Assert.Equal(SurveyFeedbackExportExecutionState.Queued, current.State);
                Assert.Equal(0, current.AttemptCount);
                Assert.Empty(root.EnumerateFiles("*", SearchOption.AllDirectories));
                Assert.Equal(0, await db.Set<SurveyFeedbackExportArtifactReservation>()
                    .CountAsync(row => row.ExportRequestId == key.ExportRequestId));

                await using var stoppedDb = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                var settings = await stoppedDb.Set<EventFeedbackSettings>().SingleAsync(row => row.EventId == activity.Id);
                settings.SetResultsStop(settings.VersionNo, true);
                await stoppedDb.SaveChangesAsync();
                Assert.False((await authority.ResolveAsync(key, CancellationToken.None)).IsSuccess);
            }
            finally
            {
                root.Delete(recursive: true);
            }
        });

    [PostgreSqlFact]
    public Task InactiveAuthorizedCompletionCommitsReadyAndScopedAuditExactlyOnce() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var (presentationId, _) = await SeedAsync(database, host, project, activity);
            var key = await RequestBuildAsync(host, presentationId, "synthetic-build-complete");
            var root = Directory.CreateTempSubdirectory("coglatas-aq-build-completion-");
            try
            {
                await using var scope = host.Services.CreateAsyncScope();
                var services = scope.ServiceProvider;
                services.GetRequiredService<CurrentTenantService>().SetTenant(host.Tenant.Id, host.Tenant.Slug);
                Assert.False(services.GetRequiredService<ICurrentUser>().IsAuthenticated);
                var db = services.GetRequiredService<AppDbContext>();
                var clock = services.GetRequiredService<IClock>();
                var authority = BuildAuthority(services);
                var executions = new EfFeedbackExportExecutionStore(db, clock);
                var reservations = new EfFeedbackExportReservationStore(db, clock);
                var provider = new LocalFileStorageService(Options.Create(new FileStorageOptions { RootPath = root.FullName }));
                var storage = new FeedbackExportArtifactStorage(provider, clock);
                var worker = new FeedbackExportBuildProcessor(executions, reservations, authority,
                    new FeedbackExportArtifactRenderer(services.GetRequiredService<IRedactionService>(), clock), storage, clock);
                var completion = new EfFeedbackExportCompletionStore(db, clock, storage, authority);

                var queued = Assert.IsType<SurveyFeedbackExportExecution>(
                    await executions.TryQueueAsync(key, CancellationToken.None));
                var staged = await worker.TryStageAsync(key, queued.VersionNo, CancellationToken.None);
                Assert.Equal(FeedbackExportBuildOutcome.StagedAwaitingCompletion, staged.Outcome);
                Assert.NotNull(staged.ExecutionVersionNo);
                Assert.NotNull(staged.ClaimToken);
                var ready = Assert.IsType<SurveyFeedbackExportExecution>(await completion.TryCompleteAsync(
                    key, staged.ExecutionVersionNo.Value, staged.ClaimToken.Value, CancellationToken.None));
                Assert.Equal(SurveyFeedbackExportExecutionState.Ready, ready.State);
                Assert.Equal(staged.ExecutionVersionNo.Value + 1, ready.VersionNo);
                Assert.Equal(staged.ClaimToken, ready.CompletedClaimToken);
                Assert.Equal(4, ready.Artifacts.Count);

                Assert.Null(await completion.TryCompleteAsync(key, ready.VersionNo, staged.ClaimToken.Value,
                    CancellationToken.None));
                await using var verify = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                var audit = await verify.AuditLogs.AsNoTracking().SingleAsync(row =>
                    row.TenantId == key.TenantId && row.EntityId == key.ExportRequestId &&
                    row.Action == "SurveyFeedbackExportCompleted");
                Assert.Equal(key.RequesterId, audit.ActorUserId);
                Assert.Equal(project.Id, audit.ProjectId);
                Assert.Equal(project.WorkspaceId, audit.WorkspaceId);
                Assert.Equal("SurveyFeedbackCsv", audit.EntityType);
                Assert.Null(audit.MetadataJson);
                Assert.DoesNotContain("fictional input", audit.Summary ?? "");
                Assert.Null(audit.IpAddress);
                Assert.Null(audit.UserAgent);
                Assert.Equal(4, root.EnumerateFiles("*", SearchOption.AllDirectories).Count());

                // Ready metadata is not delivery permission. A later current
                // result-stop decision must still deny the original requester.
                var settings = await verify.Set<EventFeedbackSettings>().SingleAsync(row => row.EventId == activity.Id);
                settings.SetResultsStop(settings.VersionNo, true);
                await verify.SaveChangesAsync();
                Assert.False((await authority.ResolveAsync(key, CancellationToken.None)).IsSuccess);
            }
            finally
            {
                root.Delete(recursive: true);
            }
        });

    private static FeedbackExportBuildAuthority BuildAuthority(IServiceProvider services) =>
        new(services.GetRequiredService<ICurrentTenant>(), services.GetRequiredService<SurveyFeedbackAuthorization>(),
            services.GetRequiredService<IFeedbackCsvRepository>(), services.GetRequiredService<IRedactionService>(),
            services.GetRequiredService<IClock>());

    private static async Task<FeedbackExportExecutionKey> RequestBuildAsync(AdmissionHost host, Guid presentationId, string key)
    {
        await host.LoginAsync();
        using var response = await PostAsync(host.Client, $"/api/v1/core/presentations/{presentationId:D}/feedback-export",
            key, new FeedbackCsvRequest("detail", ["questionLabel", "answerValue"]));
        Assert.Equal(HttpStatusCode.Accepted, response.StatusCode);
        using var receipt = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return new FeedbackExportExecutionKey(host.Tenant.Id, host.Actor.Id,
            receipt.RootElement.GetProperty("data").GetProperty("exportRequestId").GetGuid());
    }

    private static async Task<(Guid PresentationId, Guid AnswerId)> SeedAsync(
        string database, AdmissionHost host, Project project, ActivityEvent activity,
        PresentationParticipantRole role = PresentationParticipantRole.Reviewer, bool numeric = false)
    {
        await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
        var settings = EventFeedbackSettings.Create(activity, activity.StartsAt, activity.EndsAt, "UTC");
        var definition = FormDefinition.Create(host.Tenant.Id, host.Actor.Id, null, null, project.Id, FormPurpose.Survey,
            "Synthetic CSV feedback");
        var presentation = Presentation.Create(activity, "Synthetic export", null, activity.StartsAt, activity.EndsAt);
        var campaign = SurveyCampaign.Create(activity, project, definition);
        campaign.SetPublication(campaign.VersionNo, true, true);
        var target = SurveyTarget.Create(campaign, presentation, Guid.NewGuid().ToString("N"));
        target.Configure(target.VersionNo, settings, null, null, true, false);
        var publishedAt = DateTimeOffset.UtcNow.AddMinutes(-5);
        var field = numeric
            ? new SurveyField("rating", "Synthetic question", SurveyFieldType.Number, true, [])
            : new SurveyField("comment", "Synthetic question", SurveyFieldType.Text, true, []);
        var common = FormVersion.Publish(definition, 1, [field], publishedAt);
        var extra = TargetQuestionSetVersion.Publish(target, 1, [], publishedAt);
        var schema = PublishedSurveySchema.Compose(target, common, extra, "synthetic-export-version", publishedAt);
        var member = await db.WorkspaceMembers.SingleAsync(row =>
            row.TenantId == host.Tenant.Id && row.WorkspaceId == project.WorkspaceId && row.UserId == host.Actor.Id);
        var participant = PresentationParticipant.Assign(presentation, project, member, role);
        db.AddRange(settings, definition, presentation, campaign, target, common, extra, participant,
            new CapabilityGrant
            {
                TenantId = host.Tenant.Id,
                SubjectUserId = host.Actor.Id,
                GrantedByUserId = host.Actor.Id,
                ScopeType = CapabilityScopeType.Workspace,
                ScopeId = project.WorkspaceId,
                CapabilityKey = role == PresentationParticipantRole.Presenter ? "feedback.export.aggregate" : "feedback.export.detail",
                GrantedAt = publishedAt,
                ExpiresAt = publishedAt.AddHours(1)
            });
        await db.SaveChangesAsync();

        db.Add(schema);
        await db.SaveChangesAsync();
        target.Publish(target.VersionNo, schema);
        var answers = new Dictionary<string, JsonElement>
        {
            [field.FieldKey] = numeric ? JsonSerializer.SerializeToElement(17) : JsonSerializer.SerializeToElement("=fictional input")
        };
        var submission = FormSubmission.SubmitSurvey(definition, target, schema, answers, DateTimeOffset.UtcNow);
        db.Add(submission);
        await db.SaveChangesAsync();
        return (presentation.Id, Assert.Single(submission.Values).Id);
    }

    private static async Task<HttpResponseMessage> PostAsync(
        HttpClient client, string route, string key, FeedbackCsvRequest? body = null)
    {
        using var bootstrap = await client.GetAsync("/api/security/csrf-token");
        bootstrap.EnsureSuccessStatusCode();
        var token = await bootstrap.Content.ReadFromJsonAsync<CsrfTokenResponse>();
        Assert.NotNull(token);

        using var request = new HttpRequestMessage(HttpMethod.Post, route);
        request.Headers.Add(SecurityOptions.CsrfHeaderName, token.Token);
        request.Headers.Add("Idempotency-Key", key);
        if (body is not null)
            request.Content = JsonContent.Create(body);

        return await client.SendAsync(request);
    }
}
