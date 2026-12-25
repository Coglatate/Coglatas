using System.Data.Common;
using System.Text.Json;
using Coglatas.Application.Common.Tenancy;
using Coglatas.Application.SurveyFeedback;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Infrastructure.Persistence.SurveyFeedback;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Npgsql;

namespace Coglatas.Tests.Aq;

[Trait("Feature", "AQ")]
[Trait("Category", "PostgreSQLIntegration")]
public sealed class AqSummaryProjectionPostgreSqlTests
{
    [PostgreSqlFact]
    public Task ReducedSummaryPreservesVersionedAggregatesAndElidesPresencePayloads() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var publishedAt = activity.StartsAt.AddMinutes(1);
            var form = FormDefinition.Create(activity.TenantId, host.Actor.Id, null, null, project.Id,
                FormPurpose.Survey, "Synthetic projection form");
            var settings = EventFeedbackSettings.Create(activity, activity.StartsAt, activity.EndsAt, "UTC");
            var presentation = Presentation.Create(activity, "Synthetic projection", null, activity.StartsAt, activity.EndsAt);
            var campaign = SurveyCampaign.Create(activity, project, form);
            campaign.SetPublication(campaign.VersionNo, true, true);
            var target = SurveyTarget.Create(campaign, presentation, "synthetic-projection-marker");
            target.Configure(target.VersionNo, settings, null, null, true, false);
            SurveyField[] fields =
            [
                new("number", "Original number", SurveyFieldType.Number, true, []),
                new("scale", "Original scale", SurveyFieldType.Scale, true, [], new(Minimum: 1, Maximum: 5, Step: 1)),
                new("text", "Original text", SurveyFieldType.Text, true, []),
                new("date", "Original date", SurveyFieldType.Date, true, []),
                new("boolean", "Original boolean", SurveyFieldType.Boolean, true, []),
                new("single", "Original single", SurveyFieldType.SingleChoice, true, [new("a", "Original A"), new("b", "Original B")]),
                new("multiple", "Original multiple", SurveyFieldType.MultipleChoice, true, [new("a", "Original A"), new("b", "Original B")]),
                new("optional", "Original optional", SurveyFieldType.Text, false, []),
            ];
            var common = FormVersion.Publish(form, 1, fields, publishedAt);
            var correction = FormVersion.PublishCorrection(form, common, 2,
                fields.Select(field => field with
                {
                    Label = field.Label.Replace("Original", "Corrected", StringComparison.Ordinal),
                    Options = field.Options.Select(option => option with
                    {
                        Label = option.Label.Replace("Original", "Corrected", StringComparison.Ordinal)
                    }).ToArray()
                }).ToArray(), publishedAt.AddMinutes(1), "Clarify display labels");
            var extra = TargetQuestionSetVersion.Publish(target, 1, [], publishedAt);
            var oldSchema = PublishedSurveySchema.Compose(target, common, extra, "projection-original", publishedAt);
            var newSchema = PublishedSurveySchema.Compose(target, correction, extra, "projection-corrected", publishedAt.AddMinutes(1));
            var longText = new string('x', 4096);

            await using (var seed = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database))
            {
                seed.AddRange(form, settings, presentation, campaign, target, common, correction, extra);
                await seed.SaveChangesAsync();
                seed.AddRange(oldSchema, newSchema);
                await seed.SaveChangesAsync();

                target.Publish(target.VersionNo, oldSchema);
                var original = NewSubmission(oldSchema, 2, longText, "a", ["a", "b"]);
                seed.Add(original);
                var optionalId = common.Fields.Single(field => field.FieldKey == "optional").Id;
                // Historical JSON null is different from the literal text "null" below.
                seed.Entry(original.Values.Single(value => value.FormFieldDefinitionId == optionalId))
                    .Property(value => value.ValueJson).CurrentValue = "null";
                await seed.SaveChangesAsync();

                target.Publish(target.VersionNo, newSchema);
                seed.Add(NewSubmission(newSchema, 4, "null", "b", ["b"]));
                var hidden = NewSubmission(newSchema, 5, "Hidden synthetic answer", "a", ["a"]);
                seed.Add(hidden);
                var voided = NewSubmission(newSchema, 1, "Voided synthetic answer", "a", ["a"]);
                voided.Void(voided.VersionNo);
                seed.Add(voided);
                await seed.SaveChangesAsync();
                foreach (var answer in hidden.Values)
                {
                    var decision = new AnswerVisibilityDecision
                    {
                        TenantId = activity.TenantId,
                        FormSubmissionValueId = answer.Id,
                    };
                    decision.Decide(true, host.Actor.Id, "Synthetic moderation", expectedVersionNo: 1);
                    seed.Add(decision);
                }
                await seed.SaveChangesAsync();
            }

            var tenant = new CurrentTenantService();
            tenant.SetTenant(host.Tenant.Id, host.Tenant.Slug);
            var capture = new CaptureAnswerQuery();
            var options = new DbContextOptionsBuilder<AppDbContext>().UseNpgsql(database).AddInterceptors(capture).Options;
            await using var reader = new AppDbContext(options, tenant);
            var repository = new EfSurveyFeedbackRepository(reader);

            var input = await repository.ReadSummaryAsync(host.Tenant.Id, presentation.Id, null, null, CancellationToken.None);
            Assert.Equal(3L, input.Count);
            Assert.Null(input.PublicationVersions);
            Assert.Equal(24, input.Values.Count);
            // Replay the actual provider query against the unchanged fixture and inspect its result columns.
            // This proves payload projection, not latency or throughput qualification.
            await capture.AssertServerProjectionAsync(database, input.Values);

            var detail = await repository.ReadAsync(host.Tenant.Id, presentation.Id, null, "all", null, 10, null, CancellationToken.None);
            Assert.Equal(3, detail.Count);
            Assert.Contains(detail.SelectMany(row => row.Answers), answer =>
                answer.FieldKey == "text" && answer.ValueJson == JsonSerializer.Serialize(longText));
            Assert.Contains(detail.SelectMany(row => row.Answers), answer =>
                answer is { FieldKey: "boolean", ValueJson: "false" });
            var summary = SurveyFeedbackAggregation.Summarize(input);
            Assert.Equal(JsonSerializer.Serialize(SurveyFeedbackAggregation.Summarize(new FeedbackSummaryInput(
                detail.Count, detail.SelectMany(row => row.Answers).ToArray()))), JsonSerializer.Serialize(summary));

            Assert.Equal(8, summary.Questions.Count);
            foreach (var key in new[] { "number", "scale" })
            {
                var numeric = Assert.Single(summary.Questions, question => question.FieldKey == key);
                Assert.Equal(2L, numeric.Denominator);
                Assert.Equal(3m, numeric.Mean);
                Assert.NotNull(numeric.Statistics);
            }
            Assert.Equal(2L, Assert.Single(summary.Questions, question => question.FieldKey == "optional").Denominator);
            var choices = Assert.Single(summary.Questions, question => question.FieldKey == "multiple");
            Assert.Equal(3L, choices.Denominator);
            Assert.Equal([1L, 2L], choices.Distribution!.Select(option => option.Responses));
            Assert.Equal(["Corrected A", "Original A"], choices.Distribution![0].Labels);

            var exportRepository = new EfFeedbackCsvRepository(reader);
            var exportScope = (await repository.GetScopeAsync(host.Tenant.Id, presentation.Id, CancellationToken.None))!;
            foreach (var schema in new[] { oldSchema, newSchema })
            {
                var versioned = await repository.ReadSummaryAsync(host.Tenant.Id, presentation.Id, null, schema.VersionRef,
                    CancellationToken.None, includeVersions: true);
                var versions = Assert.IsType<FeedbackSummaryVersions>(versioned.PublicationVersions);
                Assert.False(versions.HasMore);
                Assert.Equal(new[] { oldSchema.VersionRef, newSchema.VersionRef }.Order(StringComparer.Ordinal),
                    versions.Items.Select(item => item.VersionRef).Order(StringComparer.Ordinal));
                var versionedDetail = await repository.ReadAsync(host.Tenant.Id, presentation.Id, null, "all", null, 10,
                    schema.VersionRef, CancellationToken.None);
                Assert.Equal(schema == oldSchema ? 1L : 2L, versioned.Count);
                var export = await exportRepository.ReadVisibleAsync(exportScope, 100, CancellationToken.None, schema.VersionRef);
                Assert.True(export.IsSuccess);
                Assert.Equal(versioned.Count, export.Value!.Submissions.Count);
                Assert.Equal(JsonSerializer.Serialize(SurveyFeedbackAggregation.Summarize(new FeedbackSummaryInput(
                    versionedDetail.Count, versionedDetail.SelectMany(row => row.Answers).ToArray()))),
                    JsonSerializer.Serialize(SurveyFeedbackAggregation.Summarize(versioned)));
            }

            var versionsPage = (await repository.ReadSummaryAsync(host.Tenant.Id, presentation.Id, null, null,
                CancellationToken.None, includeVersions: true)).PublicationVersions!;
            var olderPage = (await repository.ReadSummaryAsync(host.Tenant.Id, presentation.Id, null, null,
                CancellationToken.None, includeVersions: true, versionsAfter: versionsPage.Items[0].VersionRef)).PublicationVersions!;
            Assert.Equal(versionsPage.Items[1], Assert.Single(olderPage.Items));
            Assert.False(olderPage.HasMore);
            var missingAnchor = (await repository.ReadSummaryAsync(host.Tenant.Id, presentation.Id, null, null,
                CancellationToken.None, includeVersions: true, versionsAfter: "unknown-version")).PublicationVersions!;
            Assert.Empty(missingAnchor.Items);

            var filtered = await repository.ReadSummaryAsync(host.Tenant.Id, presentation.Id, "text", oldSchema.VersionRef, CancellationToken.None);
            Assert.Equal(1L, filtered.Count);
            Assert.Equal("true", Assert.Single(filtered.Values).ValueJson);
            Assert.Equal(common.Fields.Single(field => field.FieldKey == "text").Id.ToString("D"), filtered.Values[0].CompatibilityStamp);
            AssertEmpty(await repository.ReadSummaryAsync(host.Tenant.Id, presentation.Id, null, "absent-version", CancellationToken.None));
            var foreign = await repository.ReadSummaryAsync(Guid.NewGuid(), presentation.Id, null, null,
                CancellationToken.None, includeVersions: true);
            AssertEmpty(foreign);
            Assert.Empty(Assert.IsType<FeedbackSummaryVersions>(foreign.PublicationVersions).Items);

            var comparison = new EfSurveyFeedbackComparisonRepository(reader);
            var visible = await comparison.ReadAvailableCohortAsync(host.Tenant.Id, activity.Id, [presentation.Id],
                ["number", "scale"], CancellationToken.None);
            Assert.NotNull(visible);
            Assert.Equal(["2", "4"], visible.Where(sample => sample.FieldKey == "number").Select(sample => sample.ValueJson).Order());
            Assert.Equal(["2", "4"], visible.Where(sample => sample.FieldKey == "scale").Select(sample => sample.ValueJson).Order());

            // Restore one moderated answer. The other field on its submission stays hidden.
            await using (var writer = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database))
            {
                var hiddenNumber = await (from decision in writer.Set<AnswerVisibilityDecision>()
                                          join value in writer.Set<FormSubmissionValue>()
                                              on decision.FormSubmissionValueId equals value.Id
                                          join field in writer.Set<FormFieldDefinition>()
                                              on value.FormFieldDefinitionId equals field.Id
                                          where decision.TenantId == host.Tenant.Id && field.FieldKey == "number"
                                          select decision).SingleAsync();
                hiddenNumber.Decide(false, host.Actor.Id, "Synthetic restoration", hiddenNumber.VersionNo);
                await writer.SaveChangesAsync();
            }
            var restored = await comparison.ReadAvailableCohortAsync(host.Tenant.Id, activity.Id, [presentation.Id],
                ["number", "scale"], CancellationToken.None);
            Assert.NotNull(restored);
            Assert.Equal(["2", "4", "5"], restored.Where(sample => sample.FieldKey == "number").Select(sample => sample.ValueJson).Order());
            Assert.Equal(["2", "4"], restored.Where(sample => sample.FieldKey == "scale").Select(sample => sample.ValueJson).Order());

            await using (var writer = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database))
            {
                var persistedSettings = await writer.Set<EventFeedbackSettings>().SingleAsync(row => row.Id == settings.Id);
                persistedSettings.SetResultsStop(persistedSettings.VersionNo, true);
                await writer.SaveChangesAsync();
            }
            AssertEmpty(await repository.ReadSummaryAsync(host.Tenant.Id, presentation.Id, null, oldSchema.VersionRef, CancellationToken.None));

            FormSubmission NewSubmission(PublishedSurveySchema schema, int number, string text, string single, string[] multiple) =>
                FormSubmission.SubmitSurvey(form, target, schema, new Dictionary<string, JsonElement>
                {
                    ["number"] = JsonSerializer.SerializeToElement(number),
                    ["scale"] = JsonSerializer.SerializeToElement(number),
                    ["text"] = JsonSerializer.SerializeToElement(text),
                    ["date"] = JsonSerializer.SerializeToElement("2026-12-01"),
                    ["boolean"] = JsonSerializer.SerializeToElement(false),
                    ["single"] = JsonSerializer.SerializeToElement(single),
                    ["multiple"] = JsonSerializer.SerializeToElement(multiple),
                    ["optional"] = JsonSerializer.SerializeToElement("null"),
                }, DateTimeOffset.UtcNow);
        });

    private static void AssertEmpty(FeedbackSummaryInput input)
    {
        Assert.Equal(0L, input.Count);
        Assert.Empty(input.Values);
    }

    private sealed class CaptureAnswerQuery : DbCommandInterceptor
    {
        private string? _sql;
        private NpgsqlParameter[] _parameters = [];

        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(DbCommand command,
            CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
        {
            if (command.CommandText.Contains("form_submission_values", StringComparison.Ordinal))
            {
                _sql = command.CommandText;
                _parameters = command.Parameters.Cast<NpgsqlParameter>().Select(parameter => parameter.Clone()).ToArray();
            }
            return ValueTask.FromResult(result);
        }

        public async Task AssertServerProjectionAsync(string database, IReadOnlyList<FeedbackValueSnapshot> expected)
        {
            Assert.NotNull(_sql);
            await using var connection = new NpgsqlConnection(database);
            await connection.OpenAsync();
            await using var command = new NpgsqlCommand(_sql, connection);
            command.Parameters.AddRange(_parameters);
            await using var rows = await command.ExecuteReaderAsync();
            var byId = expected.ToDictionary(answer => answer.Id);
            var observed = new HashSet<Guid>();
            while (await rows.ReadAsync())
            {
                var id = rows.GetGuid(rows.GetOrdinal("Id"));
                Assert.True(observed.Add(id));
                var answer = byId[id];
                if (answer.FieldType is "Text" or "Date" or "Boolean")
                {
                    Assert.True(rows.IsDBNull(rows.GetOrdinal("ValueJson")));
                    Assert.Equal(answer.ValueJson != "null", rows.GetBoolean(rows.GetOrdinal("Present")));
                }
                else
                {
                    Assert.Equal(answer.ValueJson, rows.GetString(rows.GetOrdinal("ValueJson")));
                }
            }
            Assert.Equal(expected.Count, observed.Count);
        }
    }
}
