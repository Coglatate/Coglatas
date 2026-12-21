using System.Net;
using System.Text.Json;
using Coglatas.Application.Forms.SurveyManagement;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Tests.Aq;

public sealed partial class AqOperatorHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task LegacyQuestionDraftSurvivesAnHttpEditAndReload() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, _) =>
        {
            const string formsRoute = "/api/v1/core/forms";
            await host.LoginAsync();
            await GrantOperatorAsync(database, host, project);
            var owner = new AqFormOwnerRequest("project", project.Id);
            var form = await WriteAsync(host.Client, HttpMethod.Post, formsRoute,
                new AqCreateFormRequest(owner, "survey", "Synthetic legacy draft", null), HttpStatusCode.Created);
            var formId = form.GetProperty("id").GetGuid();
            var route = $"{formsRoute}/{formId:D}/question-draft";
            var field = new AqFormField("first", "First", "text", false, null, null);
            await WriteAsync(host.Client, HttpMethod.Put, route, new AqReplaceQuestionDraftRequest(0, [field]));

            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var draft = db.Set<SurveyQuestionDraft>().Where(row => row.FormDefinitionId == formId);
            Assert.Equal(1, await draft.ExecuteUpdateAsync(setters => setters
                .SetProperty(row => row.QuestionsJson, AqQuestionDraftTests.LegacyBareArray)
                .SetProperty(row => row.Revision, 4L)));
            var before = await draft.AsNoTracking().SingleAsync();

            var loaded = await ReadDraft();
            Assert.Equal(4, loaded.Revision);
            Assert.Equal([("first", "First", 2L), ("second", "Second", 4L)], Questions(loaded));

            var edited = field with { Label = "Edited first" };
            using (var stale = await SendAsync(host.Client, HttpMethod.Patch, route + "/questions",
                       new AqUpdateDraftQuestionRequest(1, edited)))
                Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);
            var unchanged = await draft.AsNoTracking().SingleAsync();
            Assert.Equal(before.Revision, unchanged.Revision);
            Assert.Equal(before.QuestionsJson, unchanged.QuestionsJson);

            await WriteAsync(host.Client, HttpMethod.Patch, route + "/questions",
                new AqUpdateDraftQuestionRequest(2, edited));
            var reloaded = await ReadDraft();
            Assert.Equal(5, reloaded.Revision);
            Assert.Equal([("first", "Edited first", 5L), ("second", "Second", 4L)], Questions(reloaded));

            async Task<AqQuestionDraft> ReadDraft() => Assert.IsType<AqQuestionDraft>(
                (await GetAsync(host.Client, route)).Deserialize<AqQuestionDraft>(JsonSerializerOptions.Web));

            static IEnumerable<(string, string, long)> Questions(AqQuestionDraft value) =>
                value.Questions.Select(question => (question.Field.FieldKey, question.Field.Label, question.VersionNo));
        });

    [PostgreSqlFact]
    public Task FormHistoryUsesScopedCanonicalAuditsAndImmutablePublicationFields() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, _) =>
        {
            const string formsRoute = "/api/v1/core/forms";
            var owner = new AqFormOwnerRequest("project", project.Id);
            await host.LoginAsync();
            await GrantOperatorAsync(database, host, project);
            var form = await WriteAsync(host.Client, HttpMethod.Post, formsRoute,
                new AqCreateFormRequest(owner, "survey", "Synthetic history source", null), HttpStatusCode.Created);
            var formId = form.GetProperty("id").GetGuid();
            var formRoute = $"{formsRoute}/{formId:D}";
            var draftRoute = formRoute + "/question-draft";
            var history = formRoute + "/history";

            var question = new AqFormField("original", "Original label", "text", true, null, null);
            var draft = await WriteAsync(host.Client, HttpMethod.Put, draftRoute,
                new AqReplaceQuestionDraftRequest(0, [question]));
            var revision = draft.GetProperty("revision").GetInt64();
            var version = await WriteAsync(host.Client, HttpMethod.Post, formRoute + "/versions",
                new AqPublishQuestionVersionRequest(1, "publish", null, null, null, ExpectedDraftRevision: revision),
                HttpStatusCode.Created);
            var versionId = version.GetProperty("id").GetGuid();
            var active = await GetAsync(host.Client, draftRoute);
            await WriteAsync(host.Client, HttpMethod.Put, draftRoute,
                new AqReplaceQuestionDraftRequest(active.GetProperty("revision").GetInt64(), null, Archive: true));
            var restored = await WriteAsync(host.Client, HttpMethod.Put, draftRoute,
                new AqReplaceQuestionDraftRequest(0, null, RestoreFromVersionId: versionId));
            await WriteAsync(host.Client, HttpMethod.Put, draftRoute,
                new AqReplaceQuestionDraftRequest(restored.GetProperty("revision").GetInt64(),
                    [question with { Label = "Current draft label" }]));

            var duplicate = await WriteAsync(host.Client, HttpMethod.Post, formsRoute,
                new AqCreateFormRequest(owner, "survey", "Synthetic duplicate", null, CopyFrom: new(formId, versionId)),
                HttpStatusCode.Created);
            var instantiated = await WriteAsync(host.Client, HttpMethod.Post, formsRoute,
                new AqCreateFormRequest(owner, "survey", "Synthetic standard template", null,
                    StandardTemplateVersion: "presentation-feedback-v1"), HttpStatusCode.Created);
            foreach (var (candidate, expected) in new[]
            {
                (form, "created"), (duplicate, "duplicated"), (instantiated, "template-instantiated"),
            })
            {
                var id = candidate.GetProperty("id").GetGuid();
                var page = await GetAsync(host.Client, $"{formsRoute}/{id:D}/history?category=provenance");
                var entry = Assert.Single(page.GetProperty("items").EnumerateArray());
                Assert.Equal(expected, entry.GetProperty("kind").GetString());
                Assert.Equal(host.Actor.Id, entry.GetProperty("actorRef").GetGuid());
            }

            var first = await GetAsync(host.Client, history + "?category=draft&pageSize=2");
            var entries = first.GetProperty("items").EnumerateArray().ToList();
            Assert.Equal(2, entries.Count);
            var cursor = Uri.EscapeDataString(first.GetProperty("nextCursor").GetString()!);
            using (var wrongFilter = await host.Client.GetAsync(history + "?category=publication&cursor=" + cursor))
                Assert.Equal(HttpStatusCode.BadRequest, wrongFilter.StatusCode);
            using (var wrongForm = await host.Client.GetAsync(
                $"{formsRoute}/{duplicate.GetProperty("id").GetGuid():D}/history?category=draft&cursor={cursor}"))
                Assert.Equal(HttpStatusCode.BadRequest, wrongForm.StatusCode);
            var next = await GetAsync(host.Client, history + "?category=draft&pageSize=2&cursor=" + cursor);
            entries.AddRange(next.GetProperty("items").EnumerateArray());
            Assert.Equal(4, entries.Select(entry => entry.GetProperty("id").GetGuid()).Distinct().Count());
            Assert.Equal(["draft-archived", "draft-restored", "draft-saved", "draft-saved"],
                entries.Select(entry => entry.GetProperty("kind").GetString()!).Order(StringComparer.Ordinal));
            Assert.All(entries, entry => Assert.True(entry.GetProperty("draftRevision").GetInt64() > 0));
            var timestamps = entries.Select(entry => entry.GetProperty("recordedAtUtc").GetDateTimeOffset()).ToArray();
            Assert.Equal(timestamps.OrderDescending(), timestamps);

            const string lifecycleCategory = "?category=draft-lifecycle";
            var lifecycleFirst = await GetAsync(host.Client, history + lifecycleCategory + "&pageSize=1");
            var lifecycleCursor = Uri.EscapeDataString(lifecycleFirst.GetProperty("nextCursor").GetString()!);
            var lifecycleNext = await GetAsync(host.Client, history + lifecycleCategory + "&pageSize=1&cursor=" + lifecycleCursor);
            Assert.Equal(["draft-archived", "draft-restored"], lifecycleFirst.GetProperty("items").EnumerateArray()
                .Concat(lifecycleNext.GetProperty("items").EnumerateArray())
                .Select(entry => entry.GetProperty("kind").GetString()!).Order(StringComparer.Ordinal));
            using (var wrongFilter = await host.Client.GetAsync(history + "?category=draft&cursor=" + lifecycleCursor))
                Assert.Equal(HttpStatusCode.BadRequest, wrongFilter.StatusCode);

            var publication = await GetAsync(host.Client, history + "?category=publication");
            var publicationEntry = Assert.Single(publication.GetProperty("items").EnumerateArray());
            Assert.Equal(versionId, publicationEntry.GetProperty("publicationId").GetGuid());
            Assert.Equal(revision, publicationEntry.GetProperty("draftRevision").GetInt64());
            var typedPublication = Assert.IsType<AqFormHistoryItem>(
                publicationEntry.Deserialize<AqFormHistoryItem>(JsonSerializerOptions.Web));
            Assert.Equal(versionId, typedPublication.PublicationId);
            Assert.Equal(revision, typedPublication.DraftRevision);
            Assert.Equal("published", typedPublication.Kind);
            Assert.Equal(host.Actor.Id, typedPublication.ActorRef);
            var detailRoute = $"{history}/publications/{versionId:D}";
            var immutable = await GetAsync(host.Client, detailRoute);
            var field = Assert.Single(immutable.GetProperty("fields").EnumerateArray());
            Assert.Equal("original", field.GetProperty("fieldKey").GetString());
            Assert.Equal("Original label", field.GetProperty("label").GetString());

            using (var mismatched = await host.Client.GetAsync(
                $"{formsRoute}/{duplicate.GetProperty("id").GetGuid():D}/history/publications/{versionId:D}"))
                Assert.Equal(HttpStatusCode.NotFound, mismatched.StatusCode);

            using var guest = AqPostgreSqlScenario.CreateGuestClient(host);
            guest.DefaultRequestHeaders.Add("X-Tenant-Slug", host.Tenant.Slug);
            using (var denied = await guest.GetAsync(history))
                Assert.Equal(HttpStatusCode.Unauthorized, denied.StatusCode);

            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var isolatedWorkspace = new Workspace
            {
                TenantId = project.TenantId, Slug = "history-isolated", Name = "Isolated history",
                CreatedByUserId = host.Actor.Id, Status = WorkspaceStatus.Active,
            };
            db.Workspaces.Add(isolatedWorkspace);
            var isolatedForm = FormDefinition.Create(project.TenantId, host.Actor.Id, isolatedWorkspace.Id,
                null, null, FormPurpose.Survey, "Isolated form");
            db.Set<FormDefinition>().Add(isolatedForm);
            await db.SaveChangesAsync();
            using (var denied = await host.Client.GetAsync($"{formsRoute}/{isolatedForm.Id:D}/history"))
                Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);

            var foreignTenant = new Tenant
            {
                Name = "Synthetic foreign history", DisplayName = "Synthetic foreign history", Slug = "history-foreign"
            };
            var foreignWorkspace = new Workspace
            {
                TenantId = foreignTenant.Id, Slug = "history-foreign", Name = "Foreign history",
                CreatedByUserId = host.Actor.Id, Status = WorkspaceStatus.Active,
            };
            var foreignForm = FormDefinition.Create(foreignTenant.Id, host.Actor.Id, foreignWorkspace.Id,
                null, null, FormPurpose.Survey, "Foreign form");
            db.Tenants.Add(foreignTenant);
            db.Workspaces.Add(foreignWorkspace);
            db.Set<FormDefinition>().Add(foreignForm);
            await db.SaveChangesAsync();
            using (var denied = await host.Client.GetAsync($"{formsRoute}/{foreignForm.Id:D}/history"))
                Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);

            var manage = await db.Set<CapabilityGrant>().SingleAsync(row => row.SubjectUserId == host.Actor.Id &&
                row.ScopeId == project.WorkspaceId && row.CapabilityKey == "survey.manage");
            manage.RevokedAt = DateTimeOffset.UtcNow;
            await db.SaveChangesAsync();
            using (var denied = await host.Client.GetAsync(history + "?category=draft&cursor=" + cursor))
                Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
            using (var denied = await host.Client.GetAsync(history + lifecycleCategory + "&cursor=" + lifecycleCursor))
                Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
            using (var denied = await host.Client.GetAsync(detailRoute))
                Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
        }, enableDraftArchival: true);
}
