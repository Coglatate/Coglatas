using System.Net;
using System.Net.Http.Json;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;
using AdmissionHost = Coglatas.Tests.PostgreSql.ConversationAdmissionHostedHttpTests.AdmissionHost;

namespace Coglatas.Tests.Aq;

public sealed partial class AqPublicSurveyHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task EventArchiveClosesPublicAccessWithoutChangingCommittedSubmissionOrAudit() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var survey = await SeedAsync(database, host, project, activity);
            using var guest = AqPostgreSqlScenario.CreateGuestClient(host);
            var programRoute = $"/api/v1/public/events/{survey.ProgramCode}/presentations";
            var formRoute = SurveyRoute + survey.TargetCode;
            using (var program = await guest.GetAsync(programRoute))
                Assert.Equal(HttpStatusCode.OK, program.StatusCode);
            using (var form = await guest.GetAsync(formRoute))
                Assert.Equal(HttpStatusCode.OK, form.StatusCode);

            const string key = "archive-accepted-intent";
            var payload = Payload(survey);
            using (var accepted = await SubmitAsync(guest, survey.TargetCode, key, payload))
                await ReadMinimalReceiptAsync(accepted);
            var before = await CaptureReplayStateAsync(database, 1, survey.TargetId);

            await host.LoginAsync();
            using (var archive = new HttpRequestMessage(HttpMethod.Delete, $"/api/events/{activity.Id:D}"))
            using (var archived = await SendAsync(host.Client, archive, includeCsrf: true))
                Assert.Equal(HttpStatusCode.OK, archived.StatusCode);

            using (var program = await guest.GetAsync(programRoute))
                await AssertErrorAsync(program, HttpStatusCode.NotFound, "NotFound");
            using (var form = await guest.GetAsync(formRoute))
                await AssertErrorAsync(form, HttpStatusCode.NotFound, "NotFound");
            using (var replay = await SubmitAsync(guest, survey.TargetCode, key, payload))
                await AssertErrorAsync(replay, HttpStatusCode.NotFound, "NotFound");
            using (var fresh = await SubmitAsync(guest, survey.TargetCode, "archive-new-intent", payload))
                await AssertErrorAsync(fresh, HttpStatusCode.NotFound, "NotFound");

            Assert.Equal(before, await CaptureReplayStateAsync(database, 1, survey.TargetId));
            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var savedEvent = await db.ActivityEvents.IgnoreQueryFilters().SingleAsync(row => row.Id == activity.Id);
            Assert.Equal(EventStatus.Archived, savedEvent.Status);
            Assert.NotNull(savedEvent.DeletedAt);
            var audit = await db.AuditLogs.SingleAsync(row =>
                row.TenantId == host.Tenant.Id && row.Action == "EventArchived" && row.EntityId == activity.Id);
            Assert.Equal(host.Actor.Id, audit.ActorUserId);
            Assert.Equal("ActivityEvent", audit.EntityType);
            Assert.DoesNotContain(AnswerText, audit.MetadataJson ?? string.Empty, StringComparison.Ordinal);
        });

    [PostgreSqlFact]
    public Task ArchivedEventQrHistoryRequiresCurrentManagementAuthority() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var survey = await SeedAsync(database, host, project, activity);
            await AqOperatorHostedPostgreSqlTests.GrantOperatorAsync(database, host, project);
            await host.LoginAsync();
            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var settings = await db.Set<EventFeedbackSettings>().AsNoTracking().SingleAsync(row => row.Id == survey.SettingsId);
            var target = await db.Set<SurveyTarget>().AsNoTracking().SingleAsync(row => row.Id == survey.TargetId);
            var programPath = $"/api/v1/core/events/{activity.Id:D}/program-code";
            var campaignPath = $"/api/v1/core/survey-campaigns/{target.CampaignId:D}";
            var targetPath = $"/api/v1/core/survey-targets/{target.Id:D}/public-code";
            var targetFilter = $"?targetId={target.Id:D}";

            var programCode = await RotateArchiveFixtureCodeAsync(host, programPath, settings.VersionNo);
            var targetCode = await RotateArchiveFixtureCodeAsync(host, targetPath, target.VersionNo);
            var historyRoutes = new[] { programPath + "/qr-history", campaignPath + "/qr-history" + targetFilter };
            var shareRoutes = new[] { programPath + "/qr-share", campaignPath + "/qr-share" + targetFilter };
            foreach (var route in shareRoutes)
            {
                using var generated = await host.Client.GetAsync(route);
                Assert.Equal(HttpStatusCode.OK, generated.StatusCode);
            }

            using (var archive = new HttpRequestMessage(HttpMethod.Delete, $"/api/events/{activity.Id:D}"))
            using (var archived = await SendAsync(host.Client, archive, includeCsrf: true))
                Assert.Equal(HttpStatusCode.OK, archived.StatusCode);

            foreach (var route in shareRoutes)
            {
                using var denied = await host.Client.GetAsync(route);
                await AssertErrorAsync(denied, HttpStatusCode.NotFound, "NotFound");
            }

            using var guest = AqPostgreSqlScenario.CreateGuestClient(host);
            await using var foreign = await AdmissionHost.CreateAsync(database);
            var (foreignProject, _) = await AqPostgreSqlScenario.SeedEventAsync(database, foreign);
            await AqOperatorHostedPostgreSqlTests.GrantOperatorAsync(database, foreign, foreignProject);
            await foreign.LoginAsync();
            Assert.NotEqual(host.Tenant.Id, foreign.Tenant.Id);
            foreach (var route in historyRoutes)
            {
                using var history = await GetDataAsync(host.Client, route);
                var item = Assert.Single(history.RootElement.GetProperty("data").GetProperty("items").EnumerateArray());
                Assert.Equal(host.Actor.Id, item.GetProperty("actorRef").GetGuid());
                Assert.Equal("preview", item.GetProperty("format").GetString());
                Assert.Equal("generated", item.GetProperty("outcome").GetString());
                Assert.NotEqual(Guid.Empty, Assert.Single(item.GetProperty("codeGenerationRefs").EnumerateArray()).GetGuid());
                Assert.DoesNotContain(programCode, item.GetRawText(), StringComparison.Ordinal);
                Assert.DoesNotContain(targetCode, item.GetRawText(), StringComparison.Ordinal);
                using var anonymous = await guest.GetAsync(route);
                Assert.Equal(HttpStatusCode.Unauthorized, anonymous.StatusCode);
                using var wrongTenant = await foreign.Client.GetAsync(route);
                await AssertErrorAsync(wrongTenant, HttpStatusCode.NotFound, "NotFound");
            }

            var grant = await db.Set<CapabilityGrant>().SingleAsync(row => row.TenantId == host.Tenant.Id
                && row.SubjectUserId == host.Actor.Id && row.ScopeId == project.WorkspaceId && row.CapabilityKey == "survey.manage");
            grant.RevokedAt = DateTimeOffset.UtcNow;
            await db.SaveChangesAsync();
            foreach (var route in historyRoutes)
            {
                using var revoked = await host.Client.GetAsync(route);
                await AssertErrorAsync(revoked, HttpStatusCode.NotFound, "NotFound");
            }
        });

    private static async Task<string> RotateArchiveFixtureCodeAsync(AdmissionHost host, string path, long version)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, path + "/rotate")
        {
            Content = JsonContent.Create(new { expectedVersionNo = version })
        };
        using var response = await SendAsync(host.Client, request, includeCsrf: true);
        var data = await ReadInvitationDataAsync(response, HttpStatusCode.OK);
        return Assert.IsType<string>(data.GetProperty("entryRef").GetString());
    }
}
