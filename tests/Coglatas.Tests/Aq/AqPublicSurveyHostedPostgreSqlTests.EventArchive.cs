using System.Net;
using Coglatas.Domain.Enums;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;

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
}
