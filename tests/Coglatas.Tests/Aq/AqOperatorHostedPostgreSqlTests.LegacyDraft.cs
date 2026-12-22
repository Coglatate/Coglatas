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
}
