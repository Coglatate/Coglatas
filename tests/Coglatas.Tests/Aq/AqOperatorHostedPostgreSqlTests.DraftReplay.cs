using System.Net;
using System.Text.Json;
using Coglatas.Application.Forms.SurveyManagement;
using Coglatas.Domain.Entities;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Tests.Aq;

public sealed partial class AqOperatorHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task CurrentQuestionDraftReplaysOrderedEditsAcrossHttpReloads() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, _) =>
        {
            const string formsRoute = "/api/v1/core/forms";
            await host.LoginAsync();
            await GrantOperatorAsync(database, host, project);
            var owner = new AqFormOwnerRequest("project", project.Id);
            var form = await WriteAsync(host.Client, HttpMethod.Post, formsRoute,
                new AqCreateFormRequest(owner, "survey", "Synthetic draft replay", null), HttpStatusCode.Created);
            var formId = form.GetProperty("id").GetGuid();
            var route = $"{formsRoute}/{formId:D}/question-draft";
            var first = new AqFormField("first", "First", "text", false, null, null);
            var second = new AqFormField("second", "Second", "text", false, null, null);

            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var draft = db.Set<SurveyQuestionDraft>().AsNoTracking().Where(row => row.FormDefinitionId == formId);
            Assert.False(await draft.AnyAsync());
            using (var missing = await SendAsync(host.Client, HttpMethod.Patch, route + "/questions",
                       new AqUpdateDraftQuestionRequest(1, first)))
            {
                Assert.Equal(HttpStatusCode.Conflict, missing.StatusCode);
            }

            Assert.False(await draft.AnyAsync());

            // Replay fixture v2. Each assertion reloads the saved draft through the public read path.
            await WriteAsync(host.Client, HttpMethod.Put, route,
                new AqReplaceQuestionDraftRequest(0, [first, second]));
            await AssertDraft(1, ("first", "First", 1), ("second", "Second", 1));

            var edited = first with { Label = "Edited first" };
            await WriteAsync(host.Client, HttpMethod.Patch, route + "/questions",
                new AqUpdateDraftQuestionRequest(1, edited));
            await AssertDraft(2, ("first", "Edited first", 2), ("second", "Second", 1));

            await WriteAsync(host.Client, HttpMethod.Put, route,
                new AqReplaceQuestionDraftRequest(2, [second, edited]));
            await AssertDraft(3, ("second", "Second", 3), ("first", "Edited first", 3));

            var before = await draft.SingleAsync();
            using (var stale = await SendAsync(host.Client, HttpMethod.Patch, route + "/questions",
                       new AqUpdateDraftQuestionRequest(2, first with { Label = "Stale edit" })))
            {
                Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);
            }
            var unchanged = await draft.SingleAsync();
            Assert.Equal(before.Revision, unchanged.Revision);
            Assert.Equal(before.QuestionsJson, unchanged.QuestionsJson);
            await AssertDraft(3, ("second", "Second", 3), ("first", "Edited first", 3));

            await WriteAsync(host.Client, HttpMethod.Patch, route + "/questions",
                new AqUpdateDraftQuestionRequest(3, first with { Label = "Final first" }));
            await AssertDraft(4, ("second", "Second", 3), ("first", "Final first", 4));

            async Task AssertDraft(long revision, params (string Key, string Label, long Version)[] expected)
            {
                var loaded = Assert.IsType<AqQuestionDraft>(
                    (await GetAsync(host.Client, route)).Deserialize<AqQuestionDraft>(JsonSerializerOptions.Web));
                Assert.Equal(revision, loaded.Revision);
                Assert.Equal(expected, loaded.Questions.Select(question =>
                    (question.Field.FieldKey, question.Field.Label, question.VersionNo)));
            }
        });
}
