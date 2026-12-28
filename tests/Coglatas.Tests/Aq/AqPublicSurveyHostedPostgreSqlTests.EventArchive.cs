using System.Net;
using System.Text.Json;
using Coglatas.Application.Forms.SurveyManagement;
using Coglatas.Application.Realtime;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Tests.PostgreSql;
using Coglatas.Application.Common.Tenancy;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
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
            var healthPath = $"/api/v1/core/events/{activity.Id:D}/survey-capacity-health";
            using (var denied = await host.Client.GetAsync(healthPath))
                await AssertErrorAsync(denied, HttpStatusCode.NotFound, "NotFound");
            await AqOperatorHostedPostgreSqlTests.GrantOperatorAsync(database, host, project);
            using (var health = await GetDataAsync(host.Client, healthPath))
            {
                var data = health.RootElement.GetProperty("data");
                Assert.True(data.GetProperty("archived").GetBoolean());
                Assert.Equal("1", data.GetProperty("cumulativeAcceptedCount").GetString());
            }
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
    public Task AqEventRestorationPreservesResponsesAndKeepsOldPublicLinksClosed() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var survey = await SeedAsync(database, host, project, activity);
            using var guest = AqPostgreSqlScenario.CreateGuestClient(host);
            var route = $"/api/v1/core/events/{activity.Id:D}/lifecycle";
            var historyRoute = $"/api/v1/core/events/{activity.Id:D}/management-history";
            var programRoute = $"/api/v1/public/events/{survey.ProgramCode}/presentations";
            var formRoute = SurveyRoute + survey.TargetCode;
            using (var denied = await guest.GetAsync(route))
                Assert.Equal(HttpStatusCode.Unauthorized, denied.StatusCode);
            using (var accepted = await SubmitAsync(guest, survey.TargetCode, "aq-archive-intent", Payload(survey)))
                await ReadMinimalReceiptAsync(accepted);
            var before = await CaptureReplayStateAsync(database, 1, survey.TargetId);

            await AqOperatorHostedPostgreSqlTests.GrantOperatorAsync(database, host, project);
            await host.LoginAsync();
            using var original = await GetDataAsync(host.Client, route);
            var revision = original.RootElement.GetProperty("data").GetProperty("revision").GetString();
            using (var archived = await PatchAsync(host.Client, route, new { state = "archived", expectedRevision = revision }))
                Assert.Equal(HttpStatusCode.OK, archived.StatusCode);
            using (var closed = await guest.GetAsync(formRoute))
                await AssertErrorAsync(closed, HttpStatusCode.NotFound, "NotFound");
            using (var archivedHistory = await GetDataAsync(host.Client, historyRoute))
                Assert.Contains(archivedHistory.RootElement.GetProperty("data").GetProperty("items").EnumerateArray(),
                    item => item.GetProperty("kind").GetString() == "archived" &&
                        item.GetProperty("actorRef").GetGuid() == host.Actor.Id);
            using (var stale = await PatchAsync(host.Client, route, new { state = "draft", expectedRevision = revision }))
                Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);

            using (var catalogue = await host.Client.GetAsync("/api/events?status=Archived"))
            {
                Assert.Equal(HttpStatusCode.OK, catalogue.StatusCode);
                using var page = JsonDocument.Parse(await catalogue.Content.ReadAsStringAsync());
                Assert.Contains(page.RootElement.GetProperty("items").EnumerateArray(),
                    item => item.GetProperty("id").GetGuid() == activity.Id);
            }
            using (var health = await GetDataAsync(host.Client, $"/api/v1/core/events/{activity.Id:D}/survey-capacity-health"))
                Assert.True(health.RootElement.GetProperty("data").GetProperty("archived").GetBoolean());
            using var archivedState = await GetDataAsync(host.Client, route);
            var data = archivedState.RootElement.GetProperty("data");
            Assert.Equal("archived", data.GetProperty("state").GetString());
            using (var restored = await PatchAsync(host.Client, route,
                new { state = "draft", expectedRevision = data.GetProperty("revision").GetString() }))
                Assert.Equal(HttpStatusCode.OK, restored.StatusCode);

            using (var closed = await guest.GetAsync(formRoute))
                await AssertErrorAsync(closed, HttpStatusCode.NotFound, "NotFound");
            using (var unpublished = await guest.GetAsync(programRoute))
                await AssertErrorAsync(unpublished, HttpStatusCode.NotFound, "NotFound");
            Assert.Equal(before, await CaptureReplayStateAsync(database, 1, survey.TargetId));
            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var restoredEvent = await db.ActivityEvents.SingleAsync(row => row.Id == activity.Id);
            Assert.Equal(EventStatus.Draft, restoredEvent.Status);
            Assert.Null(restoredEvent.DeletedAt);
            var settings = await db.Set<EventFeedbackSettings>().SingleAsync(row => row.Id == survey.SettingsId);
            Assert.True(settings.ReceptionStopped);
            Assert.False(settings.IsProgramPublished);
            Assert.Equal(2, await db.AuditLogs.CountAsync(row => row.TenantId == host.Tenant.Id &&
                row.EntityId == activity.Id && (row.Action == "aq.event.archive" || row.Action == "aq.event.restore")));

            using var latestHistory = await GetDataAsync(host.Client, historyRoute + "?pageSize=1");
            var historyData = latestHistory.RootElement.GetProperty("data");
            var latest = Assert.Single(historyData.GetProperty("items").EnumerateArray());
            Assert.Equal("restored", latest.GetProperty("kind").GetString());
            Assert.Equal(host.Actor.Id, latest.GetProperty("actorRef").GetGuid());
            Assert.DoesNotContain("metadataJson", latest.GetRawText(), StringComparison.OrdinalIgnoreCase);
            var olderPath = historyRoute + "?pageSize=1&cursor=" +
                Uri.EscapeDataString(historyData.GetProperty("nextCursor").GetString()!);
            using (var olderHistory = await GetDataAsync(host.Client, olderPath))
                Assert.Equal("archived", Assert.Single(olderHistory.RootElement.GetProperty("data")
                    .GetProperty("items").EnumerateArray()).GetProperty("kind").GetString());

            var grant = await db.Set<CapabilityGrant>().SingleAsync(row => row.TenantId == host.Tenant.Id &&
                row.SubjectUserId == host.Actor.Id && row.ScopeId == project.WorkspaceId && row.CapabilityKey == "survey.manage");
            grant.RevokedAt = DateTimeOffset.UtcNow;
            await db.SaveChangesAsync();
            using var deniedHistory = await host.Client.GetAsync(olderPath);
            await AssertErrorAsync(deniedHistory, HttpStatusCode.NotFound, "NotFound");
        });

    [PostgreSqlFact]
    public Task ProjectSurveyArchiveAndRestoreClosesDistributionAndPreservesHistory() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var survey = await SeedAsync(database, host, project, activity);
            using var guest = AqPostgreSqlScenario.CreateGuestClient(host);
            using (var accepted = await SubmitAsync(guest, survey.TargetCode, "project-form-archive", Payload(survey)))
                await ReadMinimalReceiptAsync(accepted);
            var before = await CaptureReplayStateAsync(database, 1, survey.TargetId);
            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var target = await db.Set<SurveyTarget>().AsNoTracking().SingleAsync(row => row.Id == survey.TargetId);
            var formId = target.FormDefinitionId;
            var list = $"/api/v1/core/forms?eventId={activity.Id:D}";
            var lifecycle = $"/api/v1/core/events/{activity.Id:D}/forms/{formId:D}/lifecycle";
            await AqOperatorHostedPostgreSqlTests.GrantOperatorAsync(database, host, project);
            await host.LoginAsync();

            using var active = await GetDataAsync(host.Client, list);
            var row = Assert.Single(active.RootElement.GetProperty("data").GetProperty("items").EnumerateArray());
            var reviewed = row.GetProperty("lifecycleRevision").GetString();
            using (var result = await PatchAsync(host.Client, lifecycle, new { state = "archived", expectedRevision = reviewed }))
                Assert.Equal(HttpStatusCode.OK, result.StatusCode);
            using (var result = await GetDataAsync(host.Client, list))
                Assert.Empty(result.RootElement.GetProperty("data").GetProperty("items").EnumerateArray());
            using (var denied = await guest.GetAsync(SurveyRoute + survey.TargetCode))
                await AssertErrorAsync(denied, HttpStatusCode.NotFound, "NotFound");

            var closedCampaign = await db.Set<SurveyCampaign>().AsNoTracking().SingleAsync(item => item.Id == target.CampaignId);
            Assert.False(closedCampaign.IsEnabled);
            Assert.False(closedCampaign.IsPublished);
            var oldCode = await db.Set<SurveyPublicCode>().AsNoTracking().SingleAsync(item => item.SurveyTargetId == survey.TargetId);
            Assert.NotNull(oldCode.RevokedAtUtc);
            Assert.Null(oldCode.ProtectedReprintValue);

            var eventRoute = $"/api/v1/core/events/{activity.Id:D}/lifecycle";
            using (var eventState = await GetDataAsync(host.Client, eventRoute))
            using (var archivedEvent = await PatchAsync(host.Client, eventRoute, new
            {
                state = "archived",
                expectedRevision = eventState.RootElement.GetProperty("data").GetProperty("revision").GetString()
            }))
                Assert.Equal(HttpStatusCode.OK, archivedEvent.StatusCode);

            using var archives = await GetDataAsync(host.Client, list + "&state=archived");
            var archived = Assert.Single(archives.RootElement.GetProperty("data").GetProperty("items").EnumerateArray());
            Assert.Equal(formId, archived.GetProperty("id").GetGuid());
            Assert.Equal("archived", archived.GetProperty("state").GetString());
            using (var history = await GetDataAsync(host.Client, $"/api/v1/core/forms/{formId:D}/history"))
                Assert.Contains(history.RootElement.GetProperty("data").GetProperty("items").EnumerateArray(),
                    entry => entry.GetProperty("kind").GetString() == "form-archived");

            using (var stale = await PatchAsync(host.Client, lifecycle, new { state = "active", expectedRevision = reviewed }))
                Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);
            using (var result = await PatchAsync(host.Client, lifecycle,
                new { state = "active", expectedRevision = archived.GetProperty("lifecycleRevision").GetString() }))
                Assert.Equal(HttpStatusCode.OK, result.StatusCode);
            using (var denied = await guest.GetAsync(SurveyRoute + survey.TargetCode))
                await AssertErrorAsync(denied, HttpStatusCode.NotFound, "NotFound");
            Assert.Equal(before, await CaptureReplayStateAsync(database, 1, survey.TargetId));
            var campaign = await db.Set<SurveyCampaign>().SingleAsync(item => item.Id == target.CampaignId);
            Assert.False(campaign.IsEnabled);
            Assert.False(campaign.IsPublished);
            var code = await db.Set<SurveyPublicCode>().SingleAsync(item => item.SurveyTargetId == survey.TargetId);
            Assert.NotNull(code.RevokedAtUtc);
            Assert.Null(code.ProtectedReprintValue);

            var hints = await db.OutboxEvents.Where(entry => entry.EventType == RealtimeEventCatalog.SurveyCatalogueInvalidated &&
                entry.AggregateId == project.WorkspaceId).ToArrayAsync();
            Assert.Equal(2, hints.Length);
            Assert.All(hints, entry =>
            {
                var envelope = Assert.IsType<DurableEventEnvelope>(
                    JsonSerializer.Deserialize<DurableEventEnvelope>(entry.PayloadJson, JsonSerializerOptions.Web));
                Assert.True(RealtimeEventCatalog.IsSurveyCatalogueInvalidation(envelope));
                var routes = Assert.IsType<RealtimeRoutingTarget[]>(
                    JsonSerializer.Deserialize<RealtimeRoutingTarget[]>(entry.RoutingJson, JsonSerializerOptions.Web));
                Assert.Equal(new RealtimeRoutingTarget(RealtimeSubscriptionType.Workspace, project.WorkspaceId), Assert.Single(routes));
            });
        });

    [PostgreSqlFact]
    public Task WorkspaceSurveyLifecycleClosesSharedEventCampaigns() =>
        VerifySharedSurveyLifecycleAsync(groupOwned: false);

    [PostgreSqlFact]
    public Task GroupSurveyLifecycleClosesSharedEventCampaigns() =>
        VerifySharedSurveyLifecycleAsync(groupOwned: true);

    private static Task VerifySharedSurveyLifecycleAsync(bool groupOwned) =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var membership = await db.WorkspaceMembers.SingleAsync(row =>
                row.WorkspaceId == host.Workspace.Id && row.UserId == host.Actor.Id);
            membership.Role = WorkspaceRole.Admin;
            Guid? groupId = null;
            if (groupOwned)
            {
                var group = new Group { WorkspaceId = host.Workspace.Id, TenantId = project.TenantId,
                    CreatedByUserId = host.Actor.Id, Name = "Synthetic Survey Group", Slug = "synthetic-survey-group" };
                db.Add(group);
                db.Add(new GroupMember { GroupId = group.Id, TenantId = project.TenantId, UserId = host.Actor.Id,
                    Role = GroupRole.Owner, JoinedAt = DateTimeOffset.UtcNow });
                groupId = group.Id;
                var savedProject = await db.Projects.SingleAsync(row => row.Id == project.Id);
                savedProject.GroupId = groupId;
                project.GroupId = groupId;
            }
            var secondProject = new Project { TenantId = project.TenantId, WorkspaceId = project.WorkspaceId, GroupId = groupId,
                OwnerUserId = host.Actor.Id, CreatedByUserId = host.Actor.Id, Name = "Second survey project",
                Slug = "second-survey-project", Status = ProjectStatus.Active };
            var secondEvent = new ActivityEvent { TenantId = activity.TenantId, ProjectId = secondProject.Id,
                CreatedByUserId = host.Actor.Id, Title = "Second survey Event", StartsAt = activity.StartsAt,
                EndsAt = activity.EndsAt, Status = EventStatus.Published };
            db.AddRange(secondProject, secondEvent);
            var form = FormDefinition.Create(project.TenantId, host.Actor.Id, groupOwned ? null : host.Workspace.Id,
                groupId, null, FormPurpose.Survey, "Cross-project questionnaire");
            var version = FormVersion.Publish(form, 1, [new(FieldKey, "Comment", SurveyFieldType.Text, true, [])],
                DateTimeOffset.UtcNow.AddMinutes(-10));
            db.AddRange(form, version);
            await db.SaveChangesAsync();
            var first = await SeedAsync(database, host, project, activity, sharedFormId: form.Id);
            var second = await SeedAsync(database, host, secondProject, secondEvent, sharedFormId: form.Id);
            await AqOperatorHostedPostgreSqlTests.GrantOperatorAsync(database, host, project);
            await host.LoginAsync();

            async Task<bool> CanSharePresence(Guid tenantId, Guid actorId, Guid workspaceId, Guid? targetId = null)
            {
                await using var scope = host.Services.CreateAsyncScope();
                var services = scope.ServiceProvider;
                services.GetRequiredService<CurrentTenantService>().SetTenant(host.Tenant.Id, host.Tenant.Slug);
                var authoring = services.GetRequiredService<AqSurveyManagementService>();
                return targetId is { } target
                    ? await authoring.CanShareTargetEditorPresenceAsync(tenantId, actorId, workspaceId, target, CancellationToken.None)
                    : await authoring.CanShareWorkspaceEditorPresenceAsync(tenantId, actorId, workspaceId, form.Id, CancellationToken.None);
            }

            Assert.True(await CanSharePresence(host.Tenant.Id, host.Actor.Id, host.Workspace.Id));
            Assert.False(await CanSharePresence(host.Tenant.Id, host.OtherWorkspaceRecipient.Id, host.Workspace.Id));
            Assert.False(await CanSharePresence(Guid.NewGuid(), host.Actor.Id, host.Workspace.Id));
            Assert.False(await CanSharePresence(host.Tenant.Id, host.Actor.Id, Guid.NewGuid()));
            Assert.True(await CanSharePresence(host.Tenant.Id, host.Actor.Id, host.Workspace.Id, first.TargetId));
            Assert.False(await CanSharePresence(host.Tenant.Id, host.OtherWorkspaceRecipient.Id, host.Workspace.Id, first.TargetId));
            Assert.False(await CanSharePresence(Guid.NewGuid(), host.Actor.Id, host.Workspace.Id, first.TargetId));
            Assert.False(await CanSharePresence(host.Tenant.Id, host.Actor.Id, Guid.NewGuid(), first.TargetId));
            Assert.False(await CanSharePresence(host.Tenant.Id, host.Actor.Id, host.Workspace.Id, form.Id));

            var list = groupOwned ? $"/api/v1/core/forms?eventId={activity.Id:D}" :
                $"/api/v1/core/workspaces/{host.Workspace.Id:D}/survey-forms";
            var lifecycle = groupOwned ? $"/api/v1/core/events/{activity.Id:D}/forms/{form.Id:D}/lifecycle" :
                $"{list}/{form.Id:D}/lifecycle";
            using var guest = AqPostgreSqlScenario.CreateGuestClient(host);
            foreach (var survey in new[] { first, second })
            {
                using var open = await guest.GetAsync(SurveyRoute + survey.TargetCode);
                Assert.Equal(HttpStatusCode.OK, open.StatusCode);
            }

            using var active = await GetDataAsync(host.Client, list);
            var catalogue = active.RootElement.GetProperty("data");
            if (groupOwned)
            {
                var groupOwner = Assert.Single(catalogue.GetProperty("createOwners").EnumerateArray(),
                    owner => owner.GetProperty("scopeType").GetString() == "group");
                Assert.Equal(groupId, groupOwner.GetProperty("scopeId").GetGuid());
            }
            var review = Assert.Single(catalogue.GetProperty("items").EnumerateArray());
            using (var archive = await PatchAsync(host.Client, lifecycle,
                new { state = "archived", expectedRevision = review.GetProperty("lifecycleRevision").GetString() }))
                Assert.Equal(HttpStatusCode.OK, archive.StatusCode);
            Assert.False(await CanSharePresence(host.Tenant.Id, host.Actor.Id, host.Workspace.Id));

            foreach (var survey in new[] { first, second })
            {
                using var denied = await guest.GetAsync(SurveyRoute + survey.TargetCode);
                await AssertErrorAsync(denied, HttpStatusCode.NotFound, "NotFound");
            }

            using var archives = await GetDataAsync(host.Client, list + (groupOwned ? "&" : "?") + "state=archived");
            var archived = Assert.Single(archives.RootElement.GetProperty("data").GetProperty("items").EnumerateArray());
            Assert.Equal(form.Id, archived.GetProperty("id").GetGuid());
            using (var restore = await PatchAsync(host.Client, lifecycle,
                new { state = "active", expectedRevision = archived.GetProperty("lifecycleRevision").GetString() }))
                Assert.Equal(HttpStatusCode.OK, restore.StatusCode);

            var campaigns = await db.Set<SurveyCampaign>().Where(row => row.FormDefinitionId == form.Id).ToListAsync();
            Assert.Equal(2, campaigns.Count);
            Assert.All(campaigns, campaign => Assert.False(campaign.IsPublished || campaign.IsEnabled));
            var targetIds = new[] { first.TargetId, second.TargetId };
            var codes = await db.Set<SurveyPublicCode>().Where(row => row.SurveyTargetId.HasValue &&
                Enumerable.Contains(targetIds, row.SurveyTargetId.Value)).ToListAsync();
            Assert.Equal(2, codes.Count);
            Assert.All(codes, code =>
            {
                Assert.NotNull(code.RevokedAtUtc);
                Assert.Null(code.ProtectedReprintValue);
            });
        });

    [PostgreSqlFact]
    public Task ArchivedFormBlocksExistingEventDistributionWhilePreservingResponses() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var survey = await SeedAsync(database, host, project, activity);
            using var guest = AqPostgreSqlScenario.CreateGuestClient(host);
            var programRoute = $"/api/v1/public/events/{survey.ProgramCode}/presentations";
            var formRoute = SurveyRoute + survey.TargetCode;
            using (var program = await GetDataAsync(guest, programRoute))
                Assert.Single(program.RootElement.GetProperty("data").GetProperty("presentations").EnumerateArray());
            const string key = "form-archive-accepted-intent";
            using (var accepted = await SubmitAsync(guest, survey.TargetCode, key, Payload(survey)))
                await ReadMinimalReceiptAsync(accepted);
            var before = await CaptureReplayStateAsync(database, 1, survey.TargetId);
            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var target = await db.Set<SurveyTarget>().SingleAsync(row => row.Id == survey.TargetId);
            var campaign = await db.Set<SurveyCampaign>().SingleAsync(row => row.Id == target.CampaignId);

            // Cover persisted archived rows where historical campaign and code state is still active.
            await db.Database.ExecuteSqlInterpolatedAsync(
                $"""UPDATE form_definitions SET "Status" = 'Archived' WHERE "Id" = {target.FormDefinitionId}""");

            using (var program = await GetDataAsync(guest, programRoute))
                Assert.Empty(program.RootElement.GetProperty("data").GetProperty("presentations").EnumerateArray());
            using (var form = await guest.GetAsync(formRoute))
                await AssertErrorAsync(form, HttpStatusCode.NotFound, "NotFound");
            using (var replay = await SubmitAsync(guest, survey.TargetCode, key, Payload(survey)))
                await AssertErrorAsync(replay, HttpStatusCode.NotFound, "NotFound");
            using (var fresh = await SubmitAsync(guest, survey.TargetCode, "archived-form-new-intent", Payload(survey)))
                await AssertErrorAsync(fresh, HttpStatusCode.NotFound, "NotFound");
            Assert.Equal(before, await CaptureReplayStateAsync(database, 1, survey.TargetId));

            await AqOperatorHostedPostgreSqlTests.GrantOperatorAsync(database, host, project);
            await host.LoginAsync();
            using (var readiness = await GetDataAsync(host.Client, $"/api/v1/core/events/{activity.Id:D}/program-readiness"))
                Assert.Contains(readiness.RootElement.GetProperty("data").GetProperty("issues").EnumerateArray(),
                    issue => issue.GetProperty("code").GetString() == "ProgramCampaignUnpublished");
            using (var qr = await host.Client.GetAsync($"/api/v1/core/survey-campaigns/{campaign.Id:D}/qr-share?targetId={target.Id:D}"))
                await AssertErrorAsync(qr, HttpStatusCode.NotFound, "NotFound");
            using (var enable = await PatchAsync(host.Client, $"/api/v1/core/survey-campaigns/{campaign.Id:D}",
                new { expectedVersionNo = campaign.VersionNo, enabled = true }))
                await AssertErrorAsync(enable, HttpStatusCode.NotFound, "NotFound");
            using (var rotate = new HttpRequestMessage(HttpMethod.Post, $"/api/v1/core/survey-targets/{target.Id:D}/public-code/rotate"))
            {
                rotate.Content = JsonContent.Create(new { expectedVersionNo = target.VersionNo });
                using var denied = await SendAsync(host.Client, rotate, includeCsrf: true);
                await AssertErrorAsync(denied, HttpStatusCode.NotFound, "NotFound");
            }
            using (var create = new HttpRequestMessage(HttpMethod.Post, $"/api/v1/core/events/{activity.Id:D}/survey-campaigns"))
            {
                create.Content = JsonContent.Create(new { formDefinitionId = target.FormDefinitionId });
                using var denied = await SendAsync(host.Client, create, includeCsrf: true);
                await AssertErrorAsync(denied, HttpStatusCode.NotFound, "NotFound");
            }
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
            var otherEvent = new ActivityEvent
            {
                TenantId = host.Tenant.Id,
                ProjectId = project.Id,
                CreatedByUserId = host.Actor.Id,
                Title = "Synthetic independent feedback event",
                StartsAt = activity.StartsAt,
                EndsAt = activity.EndsAt,
                Status = EventStatus.Published
            };
            db.ActivityEvents.Add(otherEvent);
            await db.SaveChangesAsync();
            var otherSurvey = await SeedAsync(database, host, project, otherEvent);
            var otherTarget = await db.Set<SurveyTarget>().AsNoTracking().SingleAsync(row => row.Id == otherSurvey.TargetId);
            Assert.Equal(target.TenantId, otherTarget.TenantId);
            Assert.NotEqual(target.EventId, otherTarget.EventId);
            Assert.NotEqual(target.CampaignId, otherTarget.CampaignId);
            var otherCampaignPath = $"/api/v1/core/survey-campaigns/{otherTarget.CampaignId:D}";
            var otherTargetFilter = $"?targetId={otherTarget.Id:D}";

            var programCode = await RotateArchiveFixtureCodeAsync(host, programPath, settings.VersionNo);
            var targetCode = await RotateArchiveFixtureCodeAsync(host, targetPath, target.VersionNo);
            var programBindingId = await db.Set<SurveyPublicCode>().AsNoTracking()
                .Where(row => row.EventId == activity.Id && row.SurveyTargetId == null && row.RevokedAtUtc == null)
                .Select(row => row.Id).SingleAsync();
            var targetBindingId = await db.Set<SurveyPublicCode>().AsNoTracking()
                .Where(row => row.SurveyTargetId == target.Id && row.RevokedAtUtc == null)
                .Select(row => row.Id).SingleAsync();
            var historyRoutes = new[]
            {
                (Route: programPath + "/qr-history", Format: "preview", Reference: programBindingId),
                (Route: campaignPath + "/qr-history", Format: "pdf", Reference: targetBindingId),
                (Route: campaignPath + "/qr-history" + targetFilter, Format: "preview", Reference: targetBindingId)
            };
            var shareRoutes = new[] { programPath + "/qr-share", campaignPath + "/qr-share" + targetFilter };
            var campaignExportRoute = campaignPath + "/qr-export?format=pdf";
            foreach (var route in shareRoutes)
            {
                using var generated = await host.Client.GetAsync(route);
                Assert.Equal(HttpStatusCode.OK, generated.StatusCode);
            }
            using (var exported = await host.Client.GetAsync(campaignExportRoute))
            {
                Assert.Equal(HttpStatusCode.OK, exported.StatusCode);
                Assert.Equal("application/pdf", exported.Content.Headers.ContentType?.MediaType);
            }
            using (var copy = new HttpRequestMessage(HttpMethod.Post, $"{campaignPath}/targets/{target.Id:D}/link-copy"))
            {
                copy.Content = JsonContent.Create(new { codeGenerationRef = targetBindingId });
                using var copied = await SendAsync(host.Client, copy, includeCsrf: true);
                Assert.Equal(HttpStatusCode.OK, copied.StatusCode);
            }
            _ = await RotateArchiveFixtureCodeAsync(host, $"/api/v1/core/survey-targets/{otherTarget.Id:D}/public-code", otherTarget.VersionNo);

            var distributionAudits = db.AuditLogs.AsNoTracking().Where(row => row.TenantId == host.Tenant.Id
                && row.Action == "aq.distribution.qr.generate"
                && (row.EntityId == activity.Id || row.EntityId == target.CampaignId || row.EntityId == target.Id));
            var expectedAuditIds = await distributionAudits.OrderBy(row => row.Id).Select(row => row.Id).ToArrayAsync();
            Assert.Equal(3, expectedAuditIds.Length);

            using (var archive = new HttpRequestMessage(HttpMethod.Delete, $"/api/events/{activity.Id:D}"))
            using (var archived = await SendAsync(host.Client, archive, includeCsrf: true))
                Assert.Equal(HttpStatusCode.OK, archived.StatusCode);

            var managementPath = $"/api/v1/core/events/{activity.Id:D}/management-history";
            using (var history = await GetDataAsync(host.Client, managementPath))
            {
                var entries = history.RootElement.GetProperty("data").GetProperty("items").EnumerateArray().ToArray();
                Assert.Equal(expectedAuditIds,
                    entries.Where(item => item.GetProperty("kind").GetString() == "qr-generated")
                        .Select(item => item.GetProperty("id").GetGuid()).Order().ToArray());
                Assert.Contains(entries, item => item.GetProperty("kind").GetString() == "survey-link-copied" &&
                    item.GetProperty("targetRef").GetGuid() == target.Id);
                Assert.DoesNotContain(entries, item => item.GetProperty("targetRef").GetGuid() == otherTarget.Id);
                Assert.DoesNotContain(programCode, history.RootElement.GetRawText(), StringComparison.Ordinal);
                Assert.DoesNotContain(targetCode, history.RootElement.GetRawText(), StringComparison.Ordinal);
                Assert.DoesNotContain("codeGenerationRefs", history.RootElement.GetRawText(), StringComparison.Ordinal);
            }

            foreach (var route in shareRoutes.Append(campaignExportRoute))
            {
                using var denied = await host.Client.GetAsync(route);
                await AssertErrorAsync(denied, HttpStatusCode.NotFound, "NotFound");
            }

            // A separate Event with the same authorized operator is not a valid target for this campaign.
            using (var otherHistory = await GetDataAsync(host.Client, otherCampaignPath + "/qr-history" + otherTargetFilter))
                Assert.Empty(otherHistory.RootElement.GetProperty("data").GetProperty("items").EnumerateArray());
            foreach (var route in new[]
            {
                campaignPath + "/qr-history" + otherTargetFilter,
                otherCampaignPath + "/qr-history" + targetFilter
            })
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
            using (var anonymousHistory = await guest.GetAsync(managementPath))
                Assert.Equal(HttpStatusCode.Unauthorized, anonymousHistory.StatusCode);
            using (var foreignHistory = await foreign.Client.GetAsync(managementPath))
                await AssertErrorAsync(foreignHistory, HttpStatusCode.NotFound, "NotFound");
            var capacityHealthPath = $"/api/v1/core/events/{activity.Id:D}/survey-capacity-health";
            using (var wrongTenant = await foreign.Client.GetAsync(capacityHealthPath))
                await AssertErrorAsync(wrongTenant, HttpStatusCode.NotFound, "NotFound");
            foreach (var (route, format, reference) in historyRoutes)
            {
                using var history = await GetDataAsync(host.Client, route);
                var entries = history.RootElement.GetProperty("data").GetProperty("items").EnumerateArray().ToArray();
                var item = Assert.Single(entries, entry => entry.GetProperty("outcome").GetString() == "generated");
                Assert.Equal(route.EndsWith(targetFilter, StringComparison.Ordinal) ? 2 : 1, entries.Length);
                Assert.Equal(host.Actor.Id, item.GetProperty("actorRef").GetGuid());
                Assert.Equal(format, item.GetProperty("format").GetString());
                Assert.Equal("generated", item.GetProperty("outcome").GetString());
                Assert.Equal(reference, Assert.Single(item.GetProperty("codeGenerationRefs").EnumerateArray()).GetGuid());
                var typedHistory = Assert.IsType<AqQrGenerationHistoryItem>(
                    item.Deserialize<AqQrGenerationHistoryItem>(JsonSerializerOptions.Web));
                Assert.Equal(host.Actor.Id, typedHistory.ActorRef);
                Assert.Equal(format, typedHistory.Format);
                Assert.Equal("generated", typedHistory.Outcome);
                Assert.Equal(reference, Assert.Single(typedHistory.CodeGenerationRefs));
                Assert.Equal(item.GetProperty("generatedAtUtc").GetDateTimeOffset(), typedHistory.GeneratedAtUtc);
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
            using (var revoked = await host.Client.GetAsync(capacityHealthPath))
                await AssertErrorAsync(revoked, HttpStatusCode.NotFound, "NotFound");
            using (var revoked = await host.Client.GetAsync(managementPath))
                await AssertErrorAsync(revoked, HttpStatusCode.NotFound, "NotFound");
            foreach (var (route, _, _) in historyRoutes)
            {
                using var revoked = await host.Client.GetAsync(route);
                await AssertErrorAsync(revoked, HttpStatusCode.NotFound, "NotFound");
            }
            Assert.Equal(expectedAuditIds,
                await distributionAudits.OrderBy(row => row.Id).Select(row => row.Id).ToArrayAsync());
        });

    private static async Task<string> RotateArchiveFixtureCodeAsync(AdmissionHost host, string path, long version)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, path + "/rotate");
        request.Content = JsonContent.Create(new { expectedVersionNo = version });
        using var response = await SendAsync(host.Client, request, includeCsrf: true);
        var data = await ReadInvitationDataAsync(response, HttpStatusCode.OK);
        return Assert.IsType<string>(data.GetProperty("entryRef").GetString());
    }
}
