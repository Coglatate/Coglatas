using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Coglatas.Application.Forms;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;

namespace Coglatas.Tests.PostgreSql;

[Trait("Category", "PostgreSQLIntegration")]
public sealed class FormAggregationHostedHttpTests
{
    [PostgreSqlFact]
    public Task MultipleChoiceReportMatchesPersistedResponsesInEitherOrder() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var host = await ConversationAdmissionHostedHttpTests.AdmissionHost.CreateAsync(database);
                await host.LoginAsync();
                string[] options = ["A", "B", "C"];
                string[][] selections = [["A", "B"], []];
                var expected = options.Select(option => new KeyValuePair<string, int>(option,
                    selections.Count(selection => selection.Contains(option, StringComparer.Ordinal)))).ToArray();

                var reversed = selections.Reverse().Select(selection => selection.Reverse().ToArray()).ToArray();
                foreach (var ordered in new[] { selections, reversed })
                {
                    var form = new InternalForm
                    {
                        TenantId = host.Tenant.Id, WorkspaceId = host.Workspace.Id, CreatedByUserId = host.Actor.Id,
                        Title = "Synthetic choice report", Status = FormStatus.Closed,
                    };
                    var question = new FormQuestion
                    {
                        TenantId = host.Tenant.Id, FormId = form.Id, QuestionText = "Synthetic options",
                        QuestionType = FormQuestionType.MultipleChoice, OptionsJson = JsonSerializer.Serialize(options),
                    };
                    Guid[] respondents = [host.Actor.Id, host.Recipient.Id];
                    var submissionStart = new DateTimeOffset(2026, 12, 14, 0, 0, 0, TimeSpan.Zero);
                    await using (var databaseWriter = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database))
                    {
                        databaseWriter.InternalForms.Add(form);
                        databaseWriter.FormQuestions.Add(question);
                        for (var index = 0; index < ordered.Length; index++)
                        {
                            var response = new FormResponse
                            {
                                TenantId = host.Tenant.Id, FormId = form.Id, RespondentUserId = respondents[index],
                                SubmittedAt = submissionStart.AddMinutes(index),
                            };
                            databaseWriter.FormResponses.Add(response);
                            var selected = ordered[index];
                            if (selected.Length > 0)
                            {
                                databaseWriter.FormAnswers.Add(new FormAnswer
                                {
                                    TenantId = host.Tenant.Id, FormResponseId = response.Id, FormQuestionId = question.Id,
                                    AnswerJson = JsonSerializer.Serialize(selected),
                                });
                            }
                        }

                        await databaseWriter.SaveChangesAsync();
                    }

                    using var result = await host.Client.GetAsync($"/api/forms/{form.Id:D}/summary");
                    Assert.Equal(HttpStatusCode.OK, result.StatusCode);
                    var summary = await result.Content.ReadFromJsonAsync<FormSummaryResponse>();
                    Assert.NotNull(summary);
                    Assert.Equal(form.Id, summary.FormId);
                    Assert.Equal(selections.Length, summary.TotalResponses);
                    var questionSummary = Assert.Single(summary.QuestionSummaries);
                    Assert.Equal(question.Id, questionSummary.FormQuestionId);
                    Assert.Equal(selections.Count(selection => selection.Length > 0), questionSummary.AnsweredCount);
                    Assert.NotNull(questionSummary.Counts);
                    Assert.Equal(expected, questionSummary.Counts.OrderBy(pair => pair.Key, StringComparer.Ordinal));
                }
            });
}
