using System.Net;
using System.Text.Json;
using Coglatas.Application.Forms.SurveyManagement;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;
using AdmissionHost = Coglatas.Tests.PostgreSql.ConversationAdmissionHostedHttpTests.AdmissionHost;

namespace Coglatas.Tests.Aq;

public sealed partial class AqOperatorHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task ArchivedWorkspaceSummaryRequiresCurrentManagementAndManagedFeedbackAuthority() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var host = await AdmissionHost.CreateAsync(database);
                await using var foreign = await AdmissionHost.CreateAsync(database);
                var (form, version) = await SeedWorkspaceExportScopeAsync(database, host);
                await host.LoginAsync();
                await foreign.LoginAsync();
                var publicationPath = $"/api/v1/core/forms/{form.Id:D}/workspace-publication";
                var active = $"{publicationPath}/summary?versionId={version.Id:D}";
                var history = active + "&archivedHistory=true";
                Assert.Equal(1, (await GetAsync(host.Client, active)).GetProperty("responses").GetInt64());

                await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                var stored = await db.Set<FormDefinition>().SingleAsync(row => row.Id == form.Id);
                stored.SetWorkspaceSurveyArchived(true);
                await db.SaveChangesAsync();
                using (var denied = await host.Client.GetAsync(history))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);

                var management = new CapabilityGrant
                {
                    TenantId = host.Tenant.Id, SubjectUserId = host.Actor.Id, GrantedByUserId = host.Actor.Id,
                    CapabilityKey = "survey.manage", ScopeType = CapabilityScopeType.Workspace, ScopeId = host.Workspace.Id,
                    GrantedAt = DateTimeOffset.UtcNow.AddMinutes(-1),
                };
                db.Add(management);
                await db.SaveChangesAsync();
                var archived = await GetAsync(host.Client, history);
                Assert.Equal(1, archived.GetProperty("responses").GetInt64());
                Assert.False(archived.GetProperty("canExportAggregate").GetBoolean());
                Assert.DoesNotContain("Synthetic answer", archived.GetRawText(), StringComparison.Ordinal);
                foreach (var (client, deniedPath) in new[]
                {
                    (foreign.Client, history),
                    (host.Client, active),
                    (host.Client, $"{publicationPath}/responses?versionId={version.Id:D}"),
                    (host.Client, $"{publicationPath}/summary?versionId={Guid.NewGuid():D}&archivedHistory=true"),
                })
                {
                    using var response = await client.GetAsync(deniedPath);
                    Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
                }

                management.RevokedAt = DateTimeOffset.UtcNow;
                await db.SaveChangesAsync();
                using var revoked = await host.Client.GetAsync(history);
                Assert.Equal(HttpStatusCode.NotFound, revoked.StatusCode);
            });

    [PostgreSqlFact]
    public Task WorkspacePublicationHistoryPagesAuthorizedChangesWithoutEntryCodes() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var host = await AdmissionHost.CreateAsync(database, environmentName: "Test",
                    configurationOverrides: new Dictionary<string, string?> { ["AQ:EnablePublicSurveys"] = "true" });
                var form = FormDefinition.Create(host.Tenant.Id, host.Actor.Id, host.Workspace.Id, null, null,
                    FormPurpose.Survey, "Synthetic Workshop Survey");
                var otherForm = FormDefinition.Create(host.Tenant.Id, host.Actor.Id, host.Workspace.Id, null, null,
                    FormPurpose.Survey, "Other Workspace Survey");
                var version = FormVersion.Publish(form, 1, [new("feedback", "Feedback", SurveyFieldType.Text, true, [])],
                    DateTimeOffset.UtcNow);
                await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                form.AdvancePublicationVersion(1);
                db.AddRange(form, otherForm, version);
                var membership = await db.WorkspaceMembers.SingleAsync(row =>
                    row.WorkspaceId == host.Workspace.Id && row.UserId == host.Actor.Id);
                membership.Role = WorkspaceRole.Admin;
                void Grant(string capability) => db.Set<CapabilityGrant>().Add(new CapabilityGrant
                {
                    TenantId = host.Tenant.Id,
                    SubjectUserId = host.Actor.Id,
                    GrantedByUserId = host.Actor.Id,
                    CapabilityKey = capability,
                    ScopeType = CapabilityScopeType.Workspace,
                    ScopeId = host.Workspace.Id,
                    GrantedAt = DateTimeOffset.UtcNow.AddMinutes(-1),
                });
                Grant("survey.questions.edit");
                await db.SaveChangesAsync();

                var publicationRoute = $"/api/v1/core/forms/{form.Id:D}/workspace-publication";
                var historyRoute = publicationRoute + "/history";
                using (var anonymous = await host.Client.GetAsync(historyRoute))
                    Assert.Equal(HttpStatusCode.Unauthorized, anonymous.StatusCode);
                await host.LoginAsync();
                using (var denied = await host.Client.GetAsync(historyRoute))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);

                using (var deniedReview = await SendAsync(host.Client, HttpMethod.Patch, publicationRoute + "/reception",
                    new AqWorkspaceSurveyReceptionRequest(null, 0, RequiresConfirmation: true)))
                    Assert.Equal(HttpStatusCode.NotFound, deniedReview.StatusCode);

                Grant("survey.manage");
                await db.SaveChangesAsync();

                var published = await WriteAsync(host.Client, HttpMethod.Put, publicationRoute,
                    new AqWorkspaceSurveyPublishRequest(version.Id, 0));
                Assert.False(published.GetProperty("hasActivePublicCode").GetBoolean());
                var issued = await WriteAsync(host.Client, HttpMethod.Post, publicationRoute + "/public-code/rotate",
                    new AqChangeCodeRequest(published.GetProperty("versionNo").GetInt64(), null));
                var closed = await WriteAsync(host.Client, HttpMethod.Patch, publicationRoute + "/reception",
                    new AqWorkspaceSurveyReceptionRequest(false, issued.GetProperty("versionNo").GetInt64()));
                Assert.True(closed.GetProperty("hasActivePublicCode").GetBoolean());

                var firstPage = await GetAsync(host.Client, historyRoute + "?pageSize=1");
                var latest = Assert.Single(firstPage.GetProperty("items").EnumerateArray());
                Assert.Equal("reception-closed", latest.GetProperty("kind").GetString());
                var cursor = Uri.EscapeDataString(firstPage.GetProperty("nextCursor").GetString()!);
                var older = await GetAsync(host.Client, historyRoute + "?cursor=" + cursor);
                var changes = older.GetProperty("items").EnumerateArray().ToArray();
                Assert.Equal(["link-issued", "version-activated"], changes.Select(item => item.GetProperty("kind").GetString()));
                Assert.Equal(version.Id, changes[1].GetProperty("questionVersionId").GetGuid());
                Assert.Equal(1, changes[1].GetProperty("questionVersionNo").GetInt64());
                Assert.Equal(2, changes.Length);
                var activation = Assert.IsType<AqWorkspaceSurveyPublicationHistoryItem>(
                    changes[1].Deserialize<AqWorkspaceSurveyPublicationHistoryItem>(JsonSerializerOptions.Web));
                var persistedActivation = await db.AuditLogs.AsNoTracking().SingleAsync(row =>
                    row.TenantId == host.Tenant.Id && row.Action == "aq.workspace-survey.publish");
                Assert.Equal(persistedActivation.Id, activation.Id);
                Assert.Equal(persistedActivation.CreatedAt, activation.RecordedAtUtc);
                Assert.Equal("version-activated", activation.Kind);
                Assert.Equal(published.GetProperty("versionNo").GetInt64(), activation.PublicationRevision);
                Assert.Equal(version.Id, activation.QuestionVersionId);
                Assert.Equal(1, activation.QuestionVersionNo);
                Assert.DoesNotContain(issued.GetProperty("entryRef").GetString()!, older.GetRawText());
                using var mismatched = await host.Client.GetAsync(
                    $"/api/v1/core/forms/{otherForm.Id:D}/workspace-publication/history?cursor={cursor}");
                Assert.Equal(HttpStatusCode.BadRequest, mismatched.StatusCode);

                var receptionRoute = publicationRoute + "/reception";
                var reopened = await WriteAsync(host.Client, HttpMethod.Patch, receptionRoute,
                    new AqWorkspaceSurveyReceptionRequest(true, closed.GetProperty("versionNo").GetInt64()));
                var now = DateTimeOffset.FromUnixTimeSeconds(DateTimeOffset.UtcNow.ToUnixTimeSeconds());
                var futureWindow = new AqWorkspaceSurveyReceptionRequest(null, reopened.GetProperty("versionNo").GetInt64(),
                    new(now.AddDays(1), now.AddDays(2)));
                var scheduled = await WriteAsync(host.Client, HttpMethod.Patch, receptionRoute, futureWindow);

                Assert.Equal("notStarted", scheduled.GetProperty("receptionReason").GetString());
                var catalogueRoute = $"/api/v1/core/workspaces/{host.Workspace.Id:D}/survey-forms?state=published";
                var item = Assert.Single((await GetAsync(host.Client, catalogueRoute)).GetProperty("items").EnumerateArray());
                Assert.Equal("notStarted", item.GetProperty("workspacePublicationState").GetString());
                Assert.False(item.GetProperty("canReadWorkspaceResponses").GetBoolean());
                var scheduledSurvey = Assert.IsType<AqFormSummary>(item.Deserialize<AqFormSummary>(JsonSerializerOptions.Web));
                Assert.Equal(form.Id, scheduledSurvey.Id);
                Assert.Equal("notStarted", scheduledSurvey.WorkspacePublicationState);
                Assert.False(scheduledSurvey.CanReadWorkspaceResponses);
                Grant("feedback.read.managed");
                await db.SaveChangesAsync();
                var authorized = Assert.Single((await GetAsync(host.Client, catalogueRoute)).GetProperty("items").EnumerateArray());
                Assert.True(authorized.GetProperty("canReadWorkspaceResponses").GetBoolean());
                var reloaded = await GetAsync(host.Client, publicationRoute);
                Assert.Equal(scheduled.GetProperty("receptionOpensAtUtc").GetDateTimeOffset(),
                    reloaded.GetProperty("receptionOpensAtUtc").GetDateTimeOffset());
                var scheduleChange = Assert.Single((await GetAsync(host.Client, historyRoute + "?pageSize=1"))
                    .GetProperty("items").EnumerateArray());
                Assert.Equal("reception-window-changed", scheduleChange.GetProperty("kind").GetString());
                using (var staleSchedule = await SendAsync(host.Client, HttpMethod.Patch, receptionRoute, futureWindow))
                    Assert.Equal(HttpStatusCode.Conflict, staleSchedule.StatusCode);

                using var guest = AqPostgreSqlScenario.CreateGuestClient(host);
                guest.DefaultRequestHeaders.Add("X-Tenant-Slug", host.Tenant.Slug);
                var publicRoute = "/api/v1/public/surveys/" + issued.GetProperty("entryRef").GetString();
                var publicForm = await GetAsync(guest, publicRoute);
                Assert.Equal("notStarted", publicForm.GetProperty("receptionReason").GetString());
                var answer = new
                {
                    versionRef = publicForm.GetProperty("versionRef").GetString(),
                    schemaDigest = publicForm.GetProperty("schemaDigest").GetString(),
                    answers = new[] { new { fieldKey = "feedback", value = "Synthetic feedback" } },
                };
                using (var early = await SendAsync(guest, HttpMethod.Post, publicRoute + "/submissions", answer, "early-workspace-response"))
                    Assert.Equal(HttpStatusCode.Conflict, early.StatusCode);

                var expired = await WriteAsync(host.Client, HttpMethod.Patch, receptionRoute,
                    new AqWorkspaceSurveyReceptionRequest(null, scheduled.GetProperty("versionNo").GetInt64(),
                        new(now.AddDays(-2), now.AddDays(-1))));
                Assert.Equal("windowExpired", (await GetAsync(guest, publicRoute)).GetProperty("receptionReason").GetString());
                using (var late = await SendAsync(guest, HttpMethod.Post, publicRoute + "/submissions", answer, "late-workspace-response"))
                    Assert.Equal(HttpStatusCode.Conflict, late.StatusCode);

                var unscheduled = await WriteAsync(host.Client, HttpMethod.Patch, receptionRoute,
                    new AqWorkspaceSurveyReceptionRequest(null, expired.GetProperty("versionNo").GetInt64(), new(null, null)));
                using (var accepted = await SendAsync(guest, HttpMethod.Post, publicRoute + "/submissions", answer, "accepted-workspace-response"))
                    Assert.Equal(HttpStatusCode.Created, accepted.StatusCode);

                Assert.False((await GetAsync(guest, publicRoute)).TryGetProperty("requiresConfirmation", out _));
                var revision = unscheduled.GetProperty("versionNo").GetInt64();
                using (var ambiguous = await SendAsync(host.Client, HttpMethod.Patch, receptionRoute,
                    new AqWorkspaceSurveyReceptionRequest(true, revision, RequiresConfirmation: true)))
                    Assert.Equal(HttpStatusCode.BadRequest, ambiguous.StatusCode);
                var requireReview = new AqWorkspaceSurveyReceptionRequest(null, revision, RequiresConfirmation: true);
                var withReview = await WriteAsync(host.Client, HttpMethod.Patch, receptionRoute, requireReview);
                Assert.True(withReview.GetProperty("requiresConfirmation").GetBoolean());
                Assert.True((await GetAsync(host.Client, publicationRoute)).GetProperty("requiresConfirmation").GetBoolean());
                var reviewForm = await GetAsync(guest, publicRoute);
                Assert.True(reviewForm.GetProperty("requiresConfirmation").GetBoolean());
                Assert.Equal(publicForm.GetProperty("schemaDigest").GetString(), reviewForm.GetProperty("schemaDigest").GetString());
                using (var staleReview = await SendAsync(host.Client, HttpMethod.Patch, receptionRoute, requireReview))
                    Assert.Equal(HttpStatusCode.Conflict, staleReview.StatusCode);
                var reviewChange = Assert.Single((await GetAsync(host.Client, historyRoute + "?pageSize=1"))
                    .GetProperty("items").EnumerateArray());
                Assert.Equal("submission-review-changed", reviewChange.GetProperty("kind").GetString());
                var revisedWindow = await WriteAsync(host.Client, HttpMethod.Patch, receptionRoute,
                    new AqWorkspaceSurveyReceptionRequest(null, withReview.GetProperty("versionNo").GetInt64(), new(null, null)));
                Assert.True((await GetAsync(guest, publicRoute)).GetProperty("requiresConfirmation").GetBoolean());
                await WriteAsync(host.Client, HttpMethod.Patch, receptionRoute,
                    new AqWorkspaceSurveyReceptionRequest(null, revisedWindow.GetProperty("versionNo").GetInt64(), RequiresConfirmation: false));
                Assert.False((await GetAsync(guest, publicRoute)).TryGetProperty("requiresConfirmation", out _));
            });
}
