using System.Net;
using System.Text.Json;
using Coglatas.Application.Auth;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Tests.PostgreSql;
using Npgsql;
using AdmissionHost = Coglatas.Tests.PostgreSql.ConversationAdmissionHostedHttpTests.AdmissionHost;

namespace Coglatas.Tests.Aq;

public sealed partial class AqOperatorHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task WorkspaceSurveyQueuedAndStoredExportsSurviveAnIndependentHostRestart() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                var root = Directory.CreateTempSubdirectory("aq-workspace-export-restart-");
                try
                {
                    string actorEmail;
                    string tenantSlug;
                    string queuedPath;
                    string contentPath;
                    byte[] saved;
                    await using (var first = await AdmissionHost.CreateAsync(database, environmentName: "Test",
                        enableDurableFeedbackExports: true, sharedDurableFixtureRoot: root.FullName))
                    {
                        var (form, version) = await SeedWorkspaceExportScopeAsync(database, first);
                        actorEmail = first.Actor.Email;
                        tenantSlug = first.Tenant.Slug;
                        await first.LoginAsync();

                        var basePath = $"/api/v1/core/forms/{form.Id:D}/workspace-publication/exports";
                        var createPath = basePath + $"?versionId={version.Id:D}";
                        var selection = new FeedbackCsvRequest("aggregate", ["questionLabel", "responseCount"]);
                        var queued = await WriteAsync(first.Client, HttpMethod.Post, createPath, selection,
                            HttpStatusCode.Accepted, "workspace-restart-queued");
                        var ready = await WriteAsync(first.Client, HttpMethod.Post, createPath, selection,
                            HttpStatusCode.Accepted, "workspace-restart-ready");
                        queuedPath = basePath + $"/{queued.GetProperty("exportRequestId").GetGuid():D}";
                        var readyPath = basePath + $"/{ready.GetProperty("exportRequestId").GetGuid():D}";
                        Assert.Equal("ready", (await WriteAsync(first.Client, HttpMethod.Post, readyPath + "/retry", new { }))
                            .GetProperty("state").GetString());
                        var grant = await WriteAsync(first.Client, HttpMethod.Post, readyPath + "/download-grants", new { },
                            HttpStatusCode.Created, "workspace-restart-grant");
                        contentPath = readyPath + $"/download-grants/{grant.GetProperty("grantId").GetGuid():D}/content";
                        using var firstDownload = await first.Client.GetAsync(contentPath);
                        Assert.Equal(HttpStatusCode.OK, firstDownload.StatusCode);
                        saved = await firstDownload.Content.ReadAsByteArrayAsync();
                        Assert.NotEmpty(saved);
                    }

                    var downgrade = await Assert.ThrowsAsync<PostgresException>(() =>
                        PostgreSqlMigrationTestDatabase.MigrateAsync(database, "20261213081514_BindWorkspaceSurveyPublicEntry"));
                    Assert.Equal(PostgresErrorCodes.CheckViolation, downgrade.SqlState);
                    Assert.Contains("while export requests exist", downgrade.MessageText);
                    // Reapply any newer migrations rolled back before the export guard rejected the downgrade.
                    await PostgreSqlMigrationTestDatabase.MigrateAsync(database);

                    await using var second = await AdmissionHost.CreateAsync(database, environmentName: "Test",
                        enableDurableFeedbackExports: true, sharedDurableFixtureRoot: root.FullName);
                    await second.LoginAsync();
                    using (var foreignTenant = await second.Client.GetAsync(contentPath))
                        Assert.Equal(HttpStatusCode.NotFound, foreignTenant.StatusCode);
                    using var returning = AqPostgreSqlScenario.CreateGuestClient(second);
                    returning.DefaultRequestHeaders.Add("X-Tenant-Slug", tenantSlug);
                    using (var unauthenticated = await returning.GetAsync(contentPath))
                        Assert.Equal(HttpStatusCode.Unauthorized, unauthenticated.StatusCode);
                    using (var login = await AdmissionHost.PostAsync(returning, "/api/auth/login",
                        new LoginRequest(actorEmail, AdmissionHost.Password)))
                        Assert.Equal(HttpStatusCode.OK, login.StatusCode);

                    Assert.Equal("queued", (await GetAsync(returning, queuedPath)).GetProperty("state").GetString());
                    using var original = await returning.GetAsync(contentPath);
                    Assert.Equal(HttpStatusCode.OK, original.StatusCode);
                    Assert.Equal(saved, await original.Content.ReadAsByteArrayAsync());
                    var resumed = await WriteAsync(returning, HttpMethod.Post, queuedPath + "/retry", new { });
                    Assert.Equal("ready", resumed.GetProperty("state").GetString());
                    Assert.Equal(1, resumed.GetProperty("attemptCount").GetInt32());
                }
                finally
                {
                    root.Delete(recursive: true);
                }
            });

    [PostgreSqlFact]
    public Task WorkspaceSurveyCancellationRejectsWrongSourcesAndReplaysAuthorizedRequests() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var host = await AdmissionHost.CreateAsync(database, environmentName: "Test", enableDurableFeedbackExports: true);
                var (form, version) = await SeedWorkspaceExportScopeAsync(database, host);
                await host.LoginAsync();

                var route = $"/api/v1/core/forms/{form.Id:D}/workspace-publication/exports";
                var selection = new FeedbackCsvRequest("aggregate", ["questionLabel", "responseCount"]);
                var queued = await WriteAsync(host.Client, HttpMethod.Post, route + $"?versionId={version.Id:D}", selection,
                    HttpStatusCode.Accepted, "workspace-cancel-queued");
                var exportId = queued.GetProperty("exportRequestId").GetGuid();
                var export = route + $"/{exportId:D}";

                using var guest = AqPostgreSqlScenario.CreateGuestClient(host);
                guest.DefaultRequestHeaders.Add("X-Tenant-Slug", host.Tenant.Slug);
                using (var denied = await SendAsync(guest, HttpMethod.Post, export + "/cancel", new { }))
                    Assert.Equal(HttpStatusCode.Unauthorized, denied.StatusCode);
                using (var wrongForm = await SendAsync(host.Client, HttpMethod.Post,
                    $"/api/v1/core/forms/{Guid.NewGuid():D}/workspace-publication/exports/{exportId:D}/cancel", new { }))
                    Assert.Equal(HttpStatusCode.NotFound, wrongForm.StatusCode);
                using (var wrongSource = await SendAsync(host.Client, HttpMethod.Post,
                    $"/api/v1/core/presentation-feedback-exports/{exportId:D}/cancel", new { }))
                    Assert.Equal(HttpStatusCode.NotFound, wrongSource.StatusCode);

                var first = await WriteAsync(host.Client, HttpMethod.Post, export + "/cancel", new { });
                var replay = await WriteAsync(host.Client, HttpMethod.Post, export + "/cancel", new { });
                Assert.Equal("cancelled", first.GetProperty("state").GetString());
                Assert.Equal(first.GetRawText(), replay.GetRawText());
                Assert.Equal("cancelled", (await GetAsync(host.Client, export)).GetProperty("state").GetString());
            });

    private static async Task<(FormDefinition Form, FormVersion Version)> SeedWorkspaceExportScopeAsync(
        string database, AdmissionHost host)
    {
        await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
        var now = DateTimeOffset.UtcNow;
        var form = FormDefinition.Create(host.Tenant.Id, host.Actor.Id, host.Workspace.Id, null, null, FormPurpose.Survey,
            "Synthetic Workspace Survey export");
        var version = FormVersion.Publish(form, 1, [new SurveyField("feedback", "Feedback", SurveyFieldType.Text, true, [])], now);
        var publication = WorkspaceSurveyPublication.Publish(host.Workspace, form, version);
        var submission = FormSubmission.SubmitWorkspaceSurvey(publication, version,
            new Dictionary<string, JsonElement> { ["feedback"] = JsonSerializer.SerializeToElement("Synthetic answer") }, now);
        db.AddRange(form, version, publication, submission);
        foreach (var capability in new[] { "feedback.read.managed", "feedback.export.aggregate" })
        {
            db.Add(new CapabilityGrant
            {
                TenantId = host.Tenant.Id,
                SubjectUserId = host.Actor.Id,
                GrantedByUserId = host.Actor.Id,
                CapabilityKey = capability,
                ScopeType = CapabilityScopeType.Workspace,
                ScopeId = host.Workspace.Id,
                GrantedAt = now
            });
        }
        await db.SaveChangesAsync();
        return (form, version);
    }
}
