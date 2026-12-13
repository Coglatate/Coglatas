using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Coglatas.Application.Auth;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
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
    public Task DurableExportHttpEnrollsOnceAndDeliversAllStoredFormats() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var host = await AdmissionHost.CreateAsync(database, environmentName: "Test",
                    enableDurableFeedbackExports: true, configureFixture: MapExportAttempt);
                var (project, activity) = await AqPostgreSqlScenario.SeedEventAsync(database, host);
                var (presentationId, answerId) = await SeedAsync(database, host, project, activity);
                var foreignTenantSlug = await SeedExportActorsAsync(database, host, project, presentationId);
                await host.LoginAsync();

                var route = $"/api/v1/core/presentations/{presentationId:D}/feedback-export";
                var selection = new FeedbackCsvRequest("detail", ["questionLabel", "answerValue"]);
                using var first = await PostAsync(host.Client, route, "durable-hosted-export", selection);
                using var replay = await PostAsync(host.Client, route, "durable-hosted-export", selection);
                Assert.Equal(HttpStatusCode.Accepted, first.StatusCode);
                Assert.Equal(HttpStatusCode.Accepted, replay.StatusCode);
                Assert.Equal(await first.Content.ReadAsStringAsync(), await replay.Content.ReadAsStringAsync());
                var data = await ReadExportDataAsync(first);
                Assert.Equal("durable", data.GetProperty("execution").GetString());
                Assert.Equal("queued", data.GetProperty("state").GetString());
                var id = data.GetProperty("exportRequestId").GetGuid();
                var statusRoute = $"/api/v1/core/presentation-feedback-exports/{id:D}";

                await AssertExportStatusAsync(host.Client, statusRoute, "queued", 0);
                using var tooEarly = await PostAsync(host.Client, statusRoute + "/download-grants", "durable-hosted-grant");
                Assert.Equal(HttpStatusCode.NotFound, tooEarly.StatusCode);

                using var attempt = await PostAsync(host.Client, $"/fixture/feedback-exports/{id:D}/attempt", "run-fixture-export");
                Assert.Equal(HttpStatusCode.NoContent, attempt.StatusCode);
                await AssertExportStatusAsync(host.Client, statusRoute, "ready", 1);

                using var issue = await PostAsync(host.Client, statusRoute + "/download-grants", "durable-hosted-grant");
                using var grantReplay = await PostAsync(host.Client, statusRoute + "/download-grants", "durable-hosted-grant");
                Assert.Equal(HttpStatusCode.Created, issue.StatusCode);
                Assert.Equal(HttpStatusCode.Created, grantReplay.StatusCode);
                Assert.Equal(await issue.Content.ReadAsStringAsync(), await grantReplay.Content.ReadAsStringAsync());
                var grant = (await ReadExportDataAsync(issue)).GetProperty("grantId").GetGuid();
                var delivery = statusRoute + $"/download-grants/{grant:D}/content";

                foreach (var (format, mediaType, marker) in new[]
                {
                    ("csv", "text/csv", "Synthetic question"),
                    ("json", "application/json", "Synthetic question"),
                    ("xlsx", XlsxMediaType, "PK"),
                    ("pdf", "application/pdf", "%PDF-1.4")
                })
                {
                    using var response = await host.Client.GetAsync($"{delivery}?format={format}");
                    Assert.Equal(HttpStatusCode.OK, response.StatusCode);
                    Assert.True(response.Headers.CacheControl!.NoStore);
                    Assert.Equal(mediaType, response.Content.Headers.ContentType?.MediaType);
                    Assert.Equal($"presentation-feedback.{format}", response.Content.Headers.ContentDisposition?.FileName?.Trim('"'));
                    Assert.Contains(marker, Encoding.UTF8.GetString(await response.Content.ReadAsByteArrayAsync()));
                }

                await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                Assert.Equal(id, (await db.Set<SurveyFeedbackExportRequest>().SingleAsync()).Id);
                Assert.Empty(await db.Set<SurveyFeedbackExportGrant>().ToArrayAsync());
                Assert.Equal(1, await db.AuditLogs.CountAsync(row => row.EntityId == id &&
                    row.Action == IFeedbackExportEnrollment.AuditAction));
                Assert.Equal(1, await db.AuditLogs.CountAsync(row => row.EntityId == grant &&
                    row.Action == IFeedbackExportStoredGrantBoundary.IssuanceAuditAction));

                await VerifyExportActorBoundariesAsync(host, foreignTenantSlug, route, statusRoute, delivery, selection);

                var hidden = new AnswerVisibilityDecision { TenantId = host.Tenant.Id, FormSubmissionValueId = answerId };
                hidden.Decide(true, host.Actor.Id, "Synthetic visibility change", hidden.VersionNo);
                db.Add(hidden);
                await db.SaveChangesAsync();
                await AssertExportStatusAsync(host.Client, statusRoute, "revoked", 1);
                using var noLongerAuthorized = await host.Client.GetAsync(delivery);
                Assert.Equal(HttpStatusCode.NotFound, noLongerAuthorized.StatusCode);
            });

    private static async Task<string> SeedExportActorsAsync(
        string database, AdmissionHost host, Project project, Guid presentationId)
    {
        using var scope = host.Services.CreateScope();
        var passwords = scope.ServiceProvider.GetRequiredService<IPasswordHasher>();
        await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
        var replacement = await db.Users.SingleAsync(user => user.Id == host.Recipient.Id);
        var foreign = await db.Users.SingleAsync(user => user.Id == host.ForeignRecipient.Id);
        replacement.PasswordHash = passwords.HashPassword(AdmissionHost.Password);
        foreign.PasswordHash = passwords.HashPassword(AdmissionHost.Password);

        var presentation = await db.Set<Presentation>().SingleAsync(item => item.Id == presentationId);
        var workspaceMember = await db.WorkspaceMembers.SingleAsync(member =>
            member.TenantId == host.Tenant.Id && member.WorkspaceId == project.WorkspaceId && member.UserId == replacement.Id);
        var now = DateTimeOffset.UtcNow;
        db.AddRange(
            new ProjectMember
            {
                TenantId = host.Tenant.Id, ProjectId = project.Id, UserId = replacement.Id,
                Role = ProjectRole.Reviewer, JoinedAt = now
            },
            PresentationParticipant.Assign(presentation, project, workspaceMember, PresentationParticipantRole.Reviewer),
            new CapabilityGrant
            {
                TenantId = host.Tenant.Id, SubjectUserId = replacement.Id, GrantedByUserId = host.Actor.Id,
                ScopeType = CapabilityScopeType.Workspace, ScopeId = project.WorkspaceId,
                CapabilityKey = "feedback.export.detail", GrantedAt = now, ExpiresAt = now.AddHours(1)
            });
        await db.SaveChangesAsync();

        var foreignMembership = await db.TenantUsers.SingleAsync(member => member.UserId == foreign.Id);
        return await db.Tenants.Where(tenant => tenant.Id == foreignMembership.TenantId)
            .Select(tenant => tenant.Slug).SingleAsync();
    }

    private static async Task VerifyExportActorBoundariesAsync(
        AdmissionHost host, string foreignTenantSlug, string creation, string status, string delivery, FeedbackCsvRequest selection)
    {
        using var session = AqPostgreSqlScenario.CreateGuestClient(host);
        session.DefaultRequestHeaders.Add("X-Tenant-Slug", host.Tenant.Slug);
        await SignInExportActorAsync(session, host.Actor);
        await AssertExportStatusAsync(session, status, "ready", 1);

        using (var logout = await AdmissionHost.PostAsync(session, "/api/auth/logout", new { }))
            Assert.Equal(HttpStatusCode.OK, logout.StatusCode);
        await SignInExportActorAsync(session, host.Recipient);
        using (var ownExport = await PostAsync(session, creation, "other-reviewer-own-export", selection))
            Assert.Equal(HttpStatusCode.Accepted, ownExport.StatusCode);
        await AssertExportHiddenAsync(session, status, delivery, "other-reviewer-grant");

        using var foreign = AqPostgreSqlScenario.CreateGuestClient(host);
        foreign.DefaultRequestHeaders.Add("X-Tenant-Slug", foreignTenantSlug);
        await SignInExportActorAsync(foreign, host.ForeignRecipient);
        await AssertExportHiddenAsync(foreign, status, delivery, "foreign-tenant-grant");
        await AssertExportStatusAsync(host.Client, status, "ready", 1);
    }

    private static async Task SignInExportActorAsync(HttpClient requester, User actor)
    {
        using var login = await AdmissionHost.PostAsync(requester, "/api/auth/login",
            new LoginRequest(actor.Email, AdmissionHost.Password));
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);
        using var identity = await requester.GetAsync("/api/auth/me");
        Assert.Equal(HttpStatusCode.OK, identity.StatusCode);
        Assert.Equal(actor.Id, (await identity.Content.ReadFromJsonAsync<CurrentUserResponse>())!.UserId);
    }

    private static async Task AssertExportHiddenAsync(HttpClient requester, string status, string delivery, string grantKey)
    {
        using var metadata = await requester.GetAsync(status);
        Assert.Equal(HttpStatusCode.NotFound, metadata.StatusCode);
        using var grant = await PostAsync(requester, status + "/download-grants", grantKey);
        Assert.Equal(HttpStatusCode.NotFound, grant.StatusCode);
        using var bytes = await requester.GetAsync(delivery);
        Assert.Equal(HttpStatusCode.NotFound, bytes.StatusCode);
        Assert.Null(bytes.Content.Headers.ContentDisposition);
    }

    [PostgreSqlFact]
    public Task DurableExportHttpCancellationIsPersistentAndReplayable() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var host = await AdmissionHost.CreateAsync(database, environmentName: "Test",
                    enableDurableFeedbackExports: true, configureFixture: MapExportAttempt);
                var (project, activity) = await AqPostgreSqlScenario.SeedEventAsync(database, host);
                var (presentationId, _) = await SeedAsync(database, host, project, activity);
                await host.LoginAsync();

                var route = $"/api/v1/core/presentations/{presentationId:D}/feedback-export";
                using var queued = await PostAsync(host.Client, route, "durable-hosted-cancel",
                    new FeedbackCsvRequest("detail", ["questionLabel"]));
                Assert.Equal(HttpStatusCode.Accepted, queued.StatusCode);
                var id = (await ReadExportDataAsync(queued)).GetProperty("exportRequestId").GetGuid();
                var statusRoute = $"/api/v1/core/presentation-feedback-exports/{id:D}";
                using var cancelled = await PostAsync(host.Client, statusRoute + "/cancel", "durable-hosted-cancel");
                using var replay = await PostAsync(host.Client, statusRoute + "/cancel", "durable-hosted-cancel");
                Assert.Equal(HttpStatusCode.OK, cancelled.StatusCode);
                Assert.Equal(HttpStatusCode.OK, replay.StatusCode);
                Assert.Equal("cancelled", (await ReadExportDataAsync(cancelled)).GetProperty("state").GetString());
                Assert.Equal("cancelled", (await ReadExportDataAsync(replay)).GetProperty("state").GetString());
                await AssertExportStatusAsync(host.Client, statusRoute, "cancelled", 0);

                using var lateAttempt = await PostAsync(host.Client, $"/fixture/feedback-exports/{id:D}/attempt", "run-fixture-export");
                Assert.Equal(HttpStatusCode.Conflict, lateAttempt.StatusCode);
                await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                Assert.Equal(1, await db.AuditLogs.CountAsync(row => row.EntityId == id &&
                    row.Action == IFeedbackExportStoredMutationBoundary.CancellationAuditAction));
            });

    [PostgreSqlFact]
    public Task DurableExportHttpEnrollmentRollsBackWhenRequiredAuditFails() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var host = await AdmissionHost.CreateAsync(database, environmentName: "Test",
                    enableDurableFeedbackExports: true);
                var (project, activity) = await AqPostgreSqlScenario.SeedEventAsync(database, host);
                var (presentationId, _) = await SeedAsync(database, host, project, activity);
                await host.LoginAsync();

                var route = $"/api/v1/core/presentations/{presentationId:D}/feedback-export";
                var selection = new FeedbackCsvRequest("detail", ["questionLabel"]);
                const string key = "durable-enrollment-rollback";

                await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                    CREATE FUNCTION test_aq_durable_enrollment_failure() RETURNS trigger LANGUAGE plpgsql AS $$
                    BEGIN
                        RAISE EXCEPTION 'Synthetic durable enrollment failure' USING ERRCODE = '23514';
                    END;
                    $$;
                    CREATE CONSTRAINT TRIGGER test_aq_durable_enrollment_failure
                    AFTER INSERT ON audit_logs DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
                    WHEN (NEW."Action" = 'SurveyFeedbackStoredExportRequested')
                    EXECUTE FUNCTION test_aq_durable_enrollment_failure();
                    """);
                try
                {
                    using var rejected = await PostAsync(host.Client, route, key, selection);
                    Assert.Equal(HttpStatusCode.InternalServerError, rejected.StatusCode);
                    Assert.DoesNotContain("Synthetic durable enrollment failure", await rejected.Content.ReadAsStringAsync());
                    await using var rolledBack = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                    Assert.False(await rolledBack.Set<SurveyFeedbackExportRequest>().AnyAsync());
                    Assert.False(await rolledBack.IdempotencyRecords.AnyAsync());
                    Assert.False(await rolledBack.AuditLogs.AnyAsync(row => row.Action == IFeedbackExportEnrollment.AuditAction));
                }
                finally
                {
                    await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                        DROP TRIGGER test_aq_durable_enrollment_failure ON audit_logs;
                        DROP FUNCTION test_aq_durable_enrollment_failure();
                        """);
                }

                using var recovered = await PostAsync(host.Client, route, key, selection);
                Assert.Equal(HttpStatusCode.Accepted, recovered.StatusCode);
                using var replay = await PostAsync(host.Client, route, key, selection);
                Assert.Equal(HttpStatusCode.Accepted, replay.StatusCode);
                Assert.Equal(await recovered.Content.ReadAsStringAsync(), await replay.Content.ReadAsStringAsync());

                var id = (await ReadExportDataAsync(recovered)).GetProperty("exportRequestId").GetGuid();
                await AssertExportStatusAsync(host.Client, $"/api/v1/core/presentation-feedback-exports/{id:D}", "queued", 0);
                await using var committed = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                Assert.Equal(id, (await committed.Set<SurveyFeedbackExportRequest>().SingleAsync()).Id);
                Assert.Equal(id, (await committed.IdempotencyRecords.SingleAsync()).ResourceId);
                Assert.Equal(id, (await committed.AuditLogs.SingleAsync(row =>
                    row.Action == IFeedbackExportEnrollment.AuditAction)).EntityId);
            });

    private static void MapExportAttempt(WebApplication host) =>
        host.MapPost("/fixture/feedback-exports/{id:guid}/attempt", async (Guid id,
            FeedbackExportSessionWorkRunner worker, CancellationToken token) =>
        {
            var result = await worker.RunSingleAsync(id, TimeSpan.FromMinutes(2), 3, token);
            if (!result.IsSuccess)
                return Results.NotFound();

            return result.Value == FeedbackExportAttemptOutcome.Ready ? Results.NoContent() : Results.Conflict();
        }).RequireAuthorization();

    private static async Task<JsonElement> ReadExportDataAsync(HttpResponseMessage response)
    {
        using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return document.RootElement.GetProperty("data").Clone();
    }

    private static async Task AssertExportStatusAsync(HttpClient client, string route, string state, int attempts)
    {
        using var response = await client.GetAsync(route);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.True(response.Headers.CacheControl!.NoStore);
        var data = await ReadExportDataAsync(response);
        Assert.Equal(state, data.GetProperty("state").GetString());
        Assert.Equal(attempts, data.GetProperty("attemptCount").GetInt32());
    }
}
