using System.Net;
using System.Security.Claims;
using System.Text.Json;
using Coglatas.Application.Common;
using Coglatas.Application.Common.Tenancy;
using Coglatas.Application.Forms.SurveyManagement;
using Coglatas.Domain.Entities;
using Coglatas.Tests.PostgreSql;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using AdmissionHost = Coglatas.Tests.PostgreSql.ConversationAdmissionHostedHttpTests.AdmissionHost;

namespace Coglatas.Tests.Aq;

public sealed partial class AqOperatorHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task CommonBranchReviewSnapshotsRemainUsableAfterDraftChangesAndArchive() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            const string forms = "/api/v1/core/forms";
            const string first = "first";
            await host.LoginAsync();
            await GrantOperatorAsync(database, host, project);

            var request = new AqCreateFormRequest(new("project", project.Id), "survey", "Synthetic common branch review", null);
            var form = await WriteAsync(host.Client, HttpMethod.Post, forms, request, HttpStatusCode.Created);
            var formId = form.GetProperty("id").GetGuid();
            var formRoute = $"{forms}/{formId:D}";
            var draftRoute = formRoute + "/question-draft";
            var collection = formRoute + "/branch-review-snapshots";
            AqFormField[] fields =
            [
                new(first, "Continue?", "boolean", false, null, null),
                new("details", "Original details", "text", true, null, null),
            ];
            using var rules = JsonDocument.Parse("""
                [{"fieldKey":"first","transitions":[
                   {"condition":{"kind":"comparison","fieldKey":"first","comparison":"equal","operand":false},
                    "destination":{"kind":"complete"}}
                ]}]
                """);
            const string eventPrefix = "/api/v1/core/events/";
            var originalVersion = await WriteAsync(host.Client, HttpMethod.Post, formRoute + "/versions",
                new AqPublishQuestionVersionRequest(form.GetProperty("versionNo").GetInt64(), "publish", fields, null, null),
                HttpStatusCode.Created);
            var versionNo = originalVersion.GetProperty("versionNo").GetInt64() + 1;
            var eventRoute = eventPrefix + activity.Id.ToString("D");
            await WriteAsync(host.Client, HttpMethod.Patch, eventRoute + "/feedback-settings", new
            {
                expectedVersionNo = 1, startAt = activity.StartsAt, endAt = activity.EndsAt, timeZone = "UTC",
            });
            var presentation = await CreatePresentationAsync(host.Client, eventRoute, activity, "Synthetic branch review presentation");
            var campaign = await WriteAsync(host.Client, HttpMethod.Post, eventRoute + "/survey-campaigns",
                new { formDefinitionId = formId }, HttpStatusCode.Created);
            var campaignRoute = $"/api/v1/core/survey-campaigns/{campaign.GetProperty("id").GetGuid():D}";
            var target = await WriteAsync(host.Client, HttpMethod.Post, campaignRoute + "/targets", new
            {
                presentationId = presentation.GetProperty("presentation").GetProperty("id").GetGuid(),
                commonVersionId = originalVersion.GetProperty("id").GetGuid(),
                settings = new { enabled = true, resultsStopped = false },
            }, HttpStatusCode.Created);
            await WriteAsync(host.Client, HttpMethod.Patch, campaignRoute, new
            {
                expectedVersionNo = campaign.GetProperty("versionNo").GetInt64(), enabled = true, published = true,
            });
            var targetId = target.GetProperty("id").GetGuid();
            var targetRoute = $"/api/v1/core/survey-targets/{targetId:D}";
            var supplementalField = new AqFormField("reflection", "Reflection", "text", true, null,
                new(Section: new("reflection-section", "Reflection")));
            var supplemental = await WriteAsync(host.Client, HttpMethod.Post, targetRoute + "/question-set-versions",
                new AqPublishQuestionVersionRequest(target.GetProperty("versionNo").GetInt64(), "publish",
                    [supplementalField], null, null), HttpStatusCode.Created);
            var compositionRoute = targetRoute + "/branch-review-composition";
            var publicRoute = "/api/v1/public/surveys/" + target.GetProperty("surveyEntryRef").GetString();
            using var guest = AqPostgreSqlScenario.CreateGuestClient(host);
            var originalPublic = await GetAsync(guest, publicRoute);

            Assert.True((await GetAsync(host.Client, collection)).GetProperty("canFreeze").GetBoolean());
            var emptyDraft = await WriteAsync(host.Client, HttpMethod.Put, draftRoute, new AqReplaceQuestionDraftRequest(0, fields));
            var initialRevision = emptyDraft.GetProperty("revision").GetInt64();
            await AssertWriteStatus(HttpStatusCode.BadRequest, collection, new AqFreezeBranchReviewSnapshotRequest(null));
            await AssertWriteStatus(HttpStatusCode.BadRequest, collection, new AqFreezeBranchReviewSnapshotRequest(initialRevision));
            var saved = await WriteAsync(host.Client, HttpMethod.Put, draftRoute,
                new AqReplaceQuestionDraftRequest(initialRevision, fields, Branch: new(rules.RootElement)));
            var revision = saved.GetProperty("revision").GetInt64();
            var freeze = new AqFreezeBranchReviewSnapshotRequest(revision);
            await AssertWriteStatus(HttpStatusCode.Conflict, collection, new AqFreezeBranchReviewSnapshotRequest(initialRevision));
            using (var denied = await guest.GetAsync(collection))
                Assert.Equal(HttpStatusCode.Unauthorized, denied.StatusCode);

            // Independent HTTP requests use separate transaction scopes.
            var pending = new[] { SendAsync(host.Client, HttpMethod.Post, collection, freeze),
                SendAsync(host.Client, HttpMethod.Post, collection, freeze) };
            var responses = await Task.WhenAll(pending);
            try
            {
                Assert.Contains(responses, response => response.StatusCode == HttpStatusCode.OK);
                Assert.All(responses, response => Assert.True(response.StatusCode is HttpStatusCode.OK or HttpStatusCode.Conflict));
            }
            finally
            {
                foreach (var response in responses)
                    response.Dispose();
            }
            var frozen = await WriteAsync(host.Client, HttpMethod.Post, collection, freeze);
            var snapshotId = frozen.GetProperty("id").GetGuid();
            var snapshotRoute = $"{collection}/{snapshotId:D}";
            var digest = frozen.GetProperty("digest").GetString();
            Assert.Matches("^[0-9a-f]{64}$", digest!);
            Assert.Equal(revision, frozen.GetProperty("sourceDraftRevision").GetInt64());
            Assert.Equal(revision, (await GetAsync(host.Client, draftRoute)).GetProperty("revision").GetInt64());

            var binding = (await GetAsync(host.Client, compositionRoute))
                .Deserialize<AqBranchReviewCompositionBinding>(JsonSerializerOptions.Web)!;
            Assert.Equal(originalVersion.GetProperty("id").GetGuid(), binding.CommonVersionId);
            Assert.Equal(supplemental.GetProperty("id").GetGuid(), binding.SupplementalVersionId);
            var compositionRequest = new AqPreviewBranchReviewCompositionRequest(binding, snapshotId, digest,
                [Answer(first, false)]);
            var early = await WriteAsync(host.Client, HttpMethod.Post, compositionRoute, compositionRequest);
            Assert.Equal([first], early.GetProperty("reachedFields").EnumerateArray().Select(field => field.GetString()));
            var typedEarly = Assert.IsType<AqBranchReviewCompositionPreview>(
                early.Deserialize<AqBranchReviewCompositionPreview>(JsonSerializerOptions.Web));
            Assert.Equal(binding, typedEarly.Binding);
            Assert.Equal(snapshotId, typedEarly.SnapshotId);
            Assert.Equal(digest, typedEarly.SnapshotDigest);
            Assert.Matches("^[0-9a-f]{64}$", typedEarly.CandidateSchemaDigest);
            Assert.Equal([first], typedEarly.ReachedFields);
            Assert.Null(typedEarly.Error);
            Assert.Null(typedEarly.FieldKey);
            Assert.Null(typedEarly.GraphVersionId);
            var rejectedAnswer = await WriteAsync(host.Client, HttpMethod.Post, compositionRoute, compositionRequest with
            {
                Answers = [Answer(first, false), Answer("reflection", "Skipped")],
            });
            Assert.Equal("outsidePath", rejectedAnswer.GetProperty("error").GetString());
            var fallthrough = await WriteAsync(host.Client, HttpMethod.Post, compositionRoute, compositionRequest with
            {
                Answers = [Answer(first, true), Answer("details", "Reached")],
            });
            Assert.Equal(["first", "details", "reflection"], fallthrough.GetProperty("reachedFields")
                .EnumerateArray().Select(field => field.GetString()));
            Assert.Equal("required", fallthrough.GetProperty("error").GetString());
            var typedFallthrough = Assert.IsType<AqBranchReviewCompositionPreview>(
                fallthrough.Deserialize<AqBranchReviewCompositionPreview>(JsonSerializerOptions.Web));
            Assert.Equal("required", typedFallthrough.Error);
            Assert.Equal("reflection", typedFallthrough.FieldKey);
            Assert.Equal(typedEarly.CandidateSchemaDigest, typedFallthrough.CandidateSchemaDigest);
            Assert.Equal(["first", "details", "reflection"], typedFallthrough.ReachedFields);
            Assert.Equal(early.GetProperty("candidateSchemaDigest").GetString(), fallthrough.GetProperty("candidateSchemaDigest").GetString());
            Assert.NotEqual(originalPublic.GetProperty("schemaDigest").GetString(), early.GetProperty("candidateSchemaDigest").GetString());
            await AssertWriteStatus(HttpStatusCode.Conflict, compositionRoute, compositionRequest with
            {
                Binding = binding with { TargetVersionNo = binding.TargetVersionNo - 1 },
            });
            await AssertWriteStatus(HttpStatusCode.Conflict, compositionRoute, compositionRequest with { SnapshotDigest = new string('0', 64) });
            using (var denied = await guest.GetAsync(compositionRoute))
                Assert.Equal(HttpStatusCode.Unauthorized, denied.StatusCode);

            await using (var grantDb = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database))
            {
                var manage = await grantDb.Set<CapabilityGrant>().SingleAsync(grant => grant.SubjectUserId == host.Actor.Id &&
                    grant.ScopeId == project.WorkspaceId && grant.CapabilityKey == "survey.manage");
                manage.RevokedAt = DateTimeOffset.UtcNow;
                await grantDb.SaveChangesAsync();
                await AssertWriteStatus(HttpStatusCode.NotFound, collection, freeze);
                Assert.False((await GetAsync(host.Client, collection)).GetProperty("canFreeze").GetBoolean());
                Assert.Equal(snapshotId, (await GetAsync(host.Client, snapshotRoute)).GetProperty("snapshot").GetProperty("id").GetGuid());
                manage.RevokedAt = null;
                await grantDb.SaveChangesAsync();

                var editor = await grantDb.Set<CapabilityGrant>().SingleAsync(grant => grant.SubjectUserId == host.Actor.Id &&
                    grant.ScopeId == project.WorkspaceId && grant.CapabilityKey == "survey.questions.edit");
                editor.RevokedAt = DateTimeOffset.UtcNow;
                await grantDb.SaveChangesAsync();
                using (var denied = await host.Client.GetAsync(compositionRoute))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                await AssertWriteStatus(HttpStatusCode.NotFound, compositionRoute, compositionRequest);
                editor.RevokedAt = null;
                await grantDb.SaveChangesAsync();
            }

            var normalPublish = new AqPublishQuestionVersionRequest(versionNo, "publish", null, null, null, revision);
            await AssertWriteStatus(HttpStatusCode.Conflict, formRoute + "/versions", normalPublish);
            await AssertWriteStatus(HttpStatusCode.Conflict, formRoute + "/versions", normalPublish with
            {
                ExpectedDraftRevision = null, Fields = fields,
            });
            var secondForm = await WriteAsync(host.Client, HttpMethod.Post, forms, request with { Title = "Other form" },
                HttpStatusCode.Created);
            var otherId = secondForm.GetProperty("id").GetGuid();
            using (var wrongOwner = await host.Client.GetAsync($"{forms}/{otherId:D}/branch-review-snapshots/{snapshotId:D}"))
                Assert.Equal(HttpStatusCode.NotFound, wrongOwner.StatusCode);

            var changed = await WriteAsync(host.Client, HttpMethod.Put, draftRoute, new AqReplaceQuestionDraftRequest(
                revision, [fields[0], fields[1] with { Label = "New details" }]));
            var changedRevision = changed.GetProperty("revision").GetInt64();
            await AssertWriteStatus(HttpStatusCode.Conflict, collection, freeze);
            var next = await WriteAsync(host.Client, HttpMethod.Post, collection, new AqFreezeBranchReviewSnapshotRequest(changedRevision));
            Assert.NotEqual(snapshotId, next.GetProperty("id").GetGuid());
            Assert.NotEqual(digest, next.GetProperty("digest").GetString());
            await AssertWriteStatus(HttpStatusCode.Conflict, compositionRoute, new AqPreviewBranchReviewCompositionRequest(
                binding, next.GetProperty("id").GetGuid(), next.GetProperty("digest").GetString(), null));
            await WriteAsync(host.Client, HttpMethod.Put, draftRoute, new AqReplaceQuestionDraftRequest(
                changedRevision, null, Archive: true));

            var restored = await WriteAsync(host.Client, HttpMethod.Put, draftRoute, new AqReplaceQuestionDraftRequest(
                0, null, RestoreFromVersionId: originalVersion.GetProperty("id").GetGuid()));
            Assert.True(restored.GetProperty("revision").GetInt64() > changedRevision);
            Assert.False(restored.TryGetProperty("branch", out _));

            const string previousMigration = "20261206022119_AddScopedSurveyTemplates";
            var rollback = await Assert.ThrowsAsync<PostgresException>(() =>
                PostgreSqlMigrationTestDatabase.MigrateAsync(database, previousMigration));
            Assert.Equal(PostgresErrorCodes.CheckViolation, rollback.SqlState);
            Assert.Contains("while it contains frozen reviews", rollback.MessageText);
            await PostgreSqlMigrationTestDatabase.MigrateAsync(database);

            var page = await GetAsync(host.Client, collection + "?pageSize=1");
            var cursor = page.GetProperty("nextCursor").GetString();
            Assert.NotNull(cursor);
            var last = await GetAsync(host.Client, collection + "?pageSize=1&cursor=" + Uri.EscapeDataString(cursor));
            Assert.Contains(snapshotId, new[] { page, last }.Select(item => item.GetProperty("items")[0].GetProperty("id").GetGuid()));
            var afterArchive = await WriteAsync(host.Client, HttpMethod.Post, compositionRoute, compositionRequest);
            Assert.Equal(early.GetProperty("candidateSchemaDigest").GetString(),
                afterArchive.GetProperty("candidateSchemaDigest").GetString());
            var historical = await GetAsync(host.Client, snapshotRoute);
            Assert.Equal("Original details", historical.GetProperty("fields")[1].GetProperty("label").GetString());
            var preview = await WriteAsync(host.Client, HttpMethod.Post, snapshotRoute + "/preview",
                new AqPreviewBranchReviewSnapshotRequest([Answer(first, false)]));
            Assert.Equal(digest, preview.GetProperty("digest").GetString());
            Assert.Equal([first], preview.GetProperty("reachedFields").EnumerateArray().Select(field => field.GetString()));
            await AssertWriteStatus(HttpStatusCode.BadRequest, snapshotRoute + "/preview",
                new AqPreviewBranchReviewSnapshotRequest([Answer(first, true), Answer(first, false)]));

            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            Assert.Equal(2, await db.Set<SurveyBranchReviewSnapshot>().CountAsync());
            var audits = await db.AuditLogs.Where(audit => audit.Action == "aq.form.branch-review.freeze").ToArrayAsync();
            Assert.Equal(2, audits.Length);
            Assert.All(audits, audit =>
            {
                using var metadata = JsonDocument.Parse(audit.MetadataJson!);
                Assert.Equal(["formDefinitionId", "sourceDraftRevision"],
                    metadata.RootElement.EnumerateObject().Select(property => property.Name).Order());
            });
            var currentPublic = await GetAsync(guest, publicRoute);
            Assert.Equal(originalPublic.GetProperty("versionRef").GetString(), currentPublic.GetProperty("versionRef").GetString());
            Assert.Equal(originalPublic.GetProperty("schemaDigest").GetString(), currentPublic.GetProperty("schemaDigest").GetString());
            Assert.Single(await db.Set<FormVersion>().Where(version => version.FormDefinitionId == formId).ToArrayAsync());
            var schemas = await db.Set<PublishedSurveySchema>().ToArrayAsync();
            Assert.Equal(2, schemas.Length);
            Assert.All(schemas, schema => Assert.Null(schema.BranchSnapshotJson));
            Assert.Equal(binding.PublicationId, await db.Set<SurveyTarget>().Where(row => row.Id == targetId)
                .Select(row => row.PublishedSchemaId).SingleAsync());
            Assert.Empty(await db.Set<FormSubmission>().ToArrayAsync());
            var update = await Assert.ThrowsAsync<PostgresException>(() => db.Set<SurveyBranchReviewSnapshot>()
                .Where(row => row.Id == snapshotId).ExecuteUpdateAsync(set => set.SetProperty(row => row.Digest, "invalid")));
            Assert.Equal(PostgresErrorCodes.CheckViolation, update.SqlState);

            // A future writer may introduce a new format in the same append-only table.
            var futureId = Guid.NewGuid();
            var futureSource = Guid.NewGuid();
            var futureFormat = SurveyBranchReviewSnapshot.CurrentFormatVersion + 1;
            await db.Database.ExecuteSqlInterpolatedAsync($"""
                INSERT INTO survey_branch_review_snapshots
                    ("Id", "TenantId", "FormDefinitionId", "SourceDraftId", "SourceDraftRevision",
                     "CreatedAtUtc", "FormatVersion", "SnapshotJson", "Digest")
                VALUES ({futureId}, {project.TenantId}, {formId}, {futureSource}, {1L}, {DateTimeOffset.UtcNow},
                        {futureFormat}, {"{}"}, {new string('0', 64)})
                """);
            var futureRoute = $"{collection}/{futureId:D}";
            using (var unsupported = await host.Client.GetAsync(futureRoute))
                Assert.Equal(HttpStatusCode.Conflict, unsupported.StatusCode);
            await AssertWriteStatus(HttpStatusCode.Conflict, futureRoute + "/preview",
                new AqPreviewBranchReviewSnapshotRequest([Answer(first, false)]));

            var graphRoute = $"{formRoute}/versions/{binding.CommonVersionId:D}/branch-graphs";
            var resumedRevision = restored.GetProperty("revision").GetInt64();
            var firstGraph = await FreezeAndBindGraphAsync(resumedRevision, rules.RootElement);
            using var opposite = JsonDocument.Parse(rules.RootElement.GetRawText().Replace("false", "true", StringComparison.Ordinal));
            var secondGraph = await FreezeAndBindGraphAsync(firstGraph.Revision, opposite.RootElement);
            Assert.NotEqual(firstGraph.Id, secondGraph.Id);
            var options = (await GetAsync(host.Client, graphRoute)).GetProperty("items").EnumerateArray().ToArray();
            Assert.Equal(new[] { firstGraph.Id, secondGraph.Id }.Order(), options.Select(item => item.GetProperty("id").GetGuid()).Order());

            await WriteAsync(host.Client, HttpMethod.Put, draftRoute,
                new AqReplaceQuestionDraftRequest(secondGraph.Revision, null, Archive: true));

            var chosen = compositionRequest with
            {
                SnapshotId = Guid.Empty, SnapshotDigest = firstGraph.Digest, GraphVersionId = firstGraph.Id,
            };
            var firstChosen = await WriteAsync(host.Client, HttpMethod.Post, compositionRoute, chosen);
            Assert.Equal(firstGraph.Id, firstChosen.GetProperty("graphVersionId").GetGuid());
            var typedChosen = Assert.IsType<AqBranchReviewCompositionPreview>(
                firstChosen.Deserialize<AqBranchReviewCompositionPreview>(JsonSerializerOptions.Web));
            Assert.Equal(firstGraph.Id, typedChosen.GraphVersionId);
            Assert.Equal([first], firstChosen.GetProperty("reachedFields").EnumerateArray().Select(field => field.GetString()));
            var secondChosen = await WriteAsync(host.Client, HttpMethod.Post, compositionRoute, chosen with
            {
                GraphVersionId = secondGraph.Id, SnapshotDigest = secondGraph.Digest,
                Answers = [Answer(first, false), Answer("details", "Reached")],
            });
            Assert.Equal(["first", "details", "reflection"], secondChosen.GetProperty("reachedFields").EnumerateArray()
                .Select(field => field.GetString()));
            await AssertWriteStatus(HttpStatusCode.BadRequest, compositionRoute, chosen with { SnapshotId = snapshotId });
            await AssertWriteStatus(HttpStatusCode.NotFound, compositionRoute, chosen with { GraphVersionId = Guid.NewGuid() });

            await using (var grantDb = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database))
            {
                var manage = await grantDb.Set<CapabilityGrant>().SingleAsync(grant => grant.SubjectUserId == host.Actor.Id &&
                    grant.ScopeId == project.WorkspaceId && grant.CapabilityKey == "survey.manage");
                manage.RevokedAt = DateTimeOffset.UtcNow;
                await grantDb.SaveChangesAsync();
                await AssertWriteStatus(HttpStatusCode.NotFound, graphRoute, new AqBindCommonBranchGraphRequest(
                    versionNo, secondGraph.Revision, secondChosen.GetProperty("snapshotId").GetGuid(), secondGraph.Digest));
                Assert.Equal(2, (await GetAsync(host.Client, graphRoute)).GetProperty("items").GetArrayLength());
                manage.RevokedAt = null;
                await grantDb.SaveChangesAsync();
            }

            using (var wrongFormGraphs = await host.Client.GetAsync(
                $"{forms}/{otherId:D}/versions/{binding.CommonVersionId:D}/branch-graphs"))
                Assert.Equal(HttpStatusCode.NotFound, wrongFormGraphs.StatusCode);
            var graphRows = await db.Set<SurveyCommonBranchGraphVersion>().ToArrayAsync();
            Assert.Equal(2, graphRows.Length);
            Assert.Equal(2, await db.AuditLogs.CountAsync(log => log.Action == "aq.form.branch-graph.bind"));
            var graphRollback = await Assert.ThrowsAsync<PostgresException>(() =>
                PostgreSqlMigrationTestDatabase.MigrateAsync(database, "20261206083250_AddSurveyBranchReviewSnapshots"));
            Assert.Equal(PostgresErrorCodes.CheckViolation, graphRollback.SqlState);
            Assert.Contains("while it contains graph versions", graphRollback.MessageText);
            await PostgreSqlMigrationTestDatabase.MigrateAsync(database);
            var firstRepin = new AqRepinTestPublicationRequest(binding, firstGraph.Id, firstGraph.Digest,
                firstChosen.GetProperty("candidateSchemaDigest").GetString(), 0);
            var nextRepin = new AqRepinTestPublicationRequest(binding, secondGraph.Id, secondGraph.Digest,
                secondChosen.GetProperty("candidateSchemaDigest").GetString(), 1);
            await AssertTestPublicationRepinAsync(database, host, targetId, firstRepin, nextRepin);
            Assert.Equal(2, (await GetAsync(host.Client, graphRoute)).GetProperty("items").GetArrayLength());
            Assert.Equal(currentPublic.GetProperty("schemaDigest").GetString(),
                (await GetAsync(guest, publicRoute)).GetProperty("schemaDigest").GetString());
            Assert.Equal(2, await db.Set<PublishedSurveySchema>().CountAsync());

            var publishRoute = targetRoute + "/branch-publication";
            var publish = new AqPublishEventSurveyBranchRequest(binding, firstGraph.Id, firstGraph.Digest,
                typedChosen.CandidateSchemaDigest, ConfirmPublicPublication: true);
            Assert.Equal(3, typedChosen.Fields!.Count);
            Assert.NotNull(typedChosen.BranchSnapshot);
            await AssertWriteStatus(HttpStatusCode.BadRequest, publishRoute, publish with { ConfirmPublicPublication = false });
            await AssertWriteStatus(HttpStatusCode.Conflict, publishRoute, publish with { CandidateSchemaDigest = new string('0', 64) });
            await AssertWriteStatus(HttpStatusCode.Conflict, publishRoute, publish with { SnapshotDigest = new string('0', 64) });
            await AssertWriteStatus(HttpStatusCode.Conflict, publishRoute, publish with
            {
                Binding = binding with { SupplementalVersionId = Guid.NewGuid() }
            });
            await using (var grantDb = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database))
            {
                var manage = await grantDb.Set<CapabilityGrant>().SingleAsync(grant => grant.SubjectUserId == host.Actor.Id &&
                    grant.ScopeId == project.WorkspaceId && grant.CapabilityKey == "survey.manage");
                manage.RevokedAt = DateTimeOffset.UtcNow;
                await grantDb.SaveChangesAsync();
                await AssertWriteStatus(HttpStatusCode.NotFound, publishRoute, publish);
                manage.RevokedAt = null;
                await grantDb.SaveChangesAsync();
            }

            var published = await WriteAsync(host.Client, HttpMethod.Post, publishRoute, publish, HttpStatusCode.Created);
            var publishedId = published.GetProperty("id").GetGuid();
            Assert.Equal(binding.TargetVersionNo + 1, published.GetProperty("targetVersionNo").GetInt64());
            await AssertWriteStatus(HttpStatusCode.Conflict, publishRoute, publish);
            var activeBinding = (await GetAsync(host.Client, compositionRoute))
                .Deserialize<AqBranchReviewCompositionBinding>(JsonSerializerOptions.Web)!;
            Assert.Equal(binding.CommonVersionId, activeBinding.CommonVersionId);
            Assert.Equal(binding.SupplementalVersionId, activeBinding.SupplementalVersionId);
            Assert.Equal(publishedId, activeBinding.PublicationId);

            var nextPreview = await WriteAsync(host.Client, HttpMethod.Post, compositionRoute, chosen with
            {
                Binding = activeBinding, GraphVersionId = secondGraph.Id, SnapshotDigest = secondGraph.Digest
            });
            var replacement = await WriteAsync(host.Client, HttpMethod.Post, publishRoute, publish with
            {
                Binding = activeBinding, BranchGraphVersionId = secondGraph.Id, SnapshotDigest = secondGraph.Digest,
                CandidateSchemaDigest = nextPreview.GetProperty("candidateSchemaDigest").GetString()
            }, HttpStatusCode.Created);
            var replacementId = replacement.GetProperty("id").GetGuid();
            var history = await db.Set<PublishedSurveySchema>().AsNoTracking().Where(row => row.SurveyTargetId == targetId).ToArrayAsync();
            Assert.Equal(4, history.Length);
            Assert.Null(history.Single(row => row.Id == binding.PublicationId).PublicBranchGraphVersionId);
            Assert.Equal(firstGraph.Id, history.Single(row => row.Id == publishedId).PublicBranchGraphVersionId);
            Assert.Equal(secondGraph.Id, history.Single(row => row.Id == replacementId).PublicBranchGraphVersionId);
            Assert.Equal(replacementId, await db.Set<SurveyTarget>().Where(row => row.Id == targetId)
                .Select(row => row.PublishedSchemaId).SingleAsync());
            Assert.Equal(2, await db.AuditLogs.CountAsync(log => log.Action == AqSurveyManagementService.PublicBranchPublicationAction));
            var publishedRollback = await Assert.ThrowsAsync<PostgresException>(() =>
                PostgreSqlMigrationTestDatabase.MigrateAsync(database, "20261213131725_PinWorkspaceSurveyBranches"));
            Assert.Equal(PostgresErrorCodes.CheckViolation, publishedRollback.SqlState);
            Assert.Contains("Event Survey public branching publications", publishedRollback.MessageText);

            async Task<(Guid Id, string Digest, long Revision)> FreezeAndBindGraphAsync(long expectedRevision, JsonElement graphRules)
            {
                var draftWithRules = await WriteAsync(host.Client, HttpMethod.Put, draftRoute,
                    new AqReplaceQuestionDraftRequest(expectedRevision, fields, Branch: new(graphRules)));
                var draftRevision = draftWithRules.GetProperty("revision").GetInt64();
                var selected = await WriteAsync(host.Client, HttpMethod.Post, collection,
                    new AqFreezeBranchReviewSnapshotRequest(draftRevision));
                var sourceId = selected.GetProperty("id").GetGuid();
                var sourceDigest = selected.GetProperty("digest").GetString()!;
                var bind = new AqBindCommonBranchGraphRequest(versionNo, draftRevision, sourceId, sourceDigest);
                await AssertWriteStatus(HttpStatusCode.Conflict, graphRoute, bind with { ExpectedDraftRevision = expectedRevision });
                var created = await WriteAsync(host.Client, HttpMethod.Post, graphRoute, bind);
                var retried = await WriteAsync(host.Client, HttpMethod.Post, graphRoute, bind);
                var id = created.GetProperty("id").GetGuid();
                Assert.Equal(id, retried.GetProperty("id").GetGuid());
                Assert.Equal(sourceId, created.GetProperty("snapshotId").GetGuid());
                return (id, sourceDigest, draftRevision);
            }

            async Task AssertWriteStatus<T>(HttpStatusCode expected, string route, T command)
            {
                using var response = await SendAsync(host.Client, HttpMethod.Post, route, command);
                Assert.Equal(expected, response.StatusCode);
            }
        }, enableDraftArchival: true, enableTestPublicationRepin: true);

    private static async Task AssertTestPublicationRepinAsync(string database, AdmissionHost host, Guid targetId,
        AqRepinTestPublicationRequest initial, AqRepinTestPublicationRequest next)
    {
        await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
        Assert.False(db.Database.HasPendingModelChanges());
        var session = await db.Set<Session>().SingleAsync(row => row.UserId == host.Actor.Id && row.RevokedAt == null);
        var badReview = await RepinAsync(initial with { CandidateSchemaDigest = new string('0', 64) });
        Assert.False(badReview.IsSuccess);
        var staleLinear = await RepinAsync(initial with
        {
            ReviewedLinearBinding = initial.ReviewedLinearBinding! with
            {
                TargetVersionNo = initial.ReviewedLinearBinding.TargetVersionNo - 1
            }
        });
        Assert.Equal("RowVersionConflict", staleLinear.ErrorDetail!.Code);
        Assert.Empty(await db.Set<SurveyTestPublicationBinding>().ToArrayAsync());
        var first = await RepinAsync(initial);
        Assert.True(first.IsSuccess, first.ErrorDetail?.Message);
        Assert.Equal(1, first.Value!.Revision);
        Assert.False((await RepinAsync(initial)).IsSuccess);

        await db.Database.ExecuteSqlRawAsync("""
            CREATE FUNCTION test_fail_repin_audit() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
                RAISE EXCEPTION 'Synthetic required repin audit failure';
            END $$;
            CREATE TRIGGER test_fail_repin_audit BEFORE INSERT ON audit_logs
                FOR EACH ROW WHEN (NEW."Action" = 'aq.target.test-publication.repin')
                EXECUTE FUNCTION test_fail_repin_audit();
            """);
        var auditError = await Assert.ThrowsAsync<DbUpdateException>(() => RepinAsync(next));
        var postgres = Assert.IsType<PostgresException>(auditError.InnerException);
        Assert.Contains("Synthetic required repin audit failure", postgres.MessageText);
        Assert.Single(await db.Set<SurveyTestPublicationBinding>().ToArrayAsync());
        Assert.Equal(1, await db.AuditLogs.CountAsync(row => row.Action == AqSurveyManagementService.TestPublicationRepinAction));
        await db.Database.ExecuteSqlRawAsync("DROP TRIGGER test_fail_repin_audit ON audit_logs; DROP FUNCTION test_fail_repin_audit();");

        var competing = await Task.WhenAll(RepinAsync(next), RepinAsync(next));
        var completed = Assert.Single(competing, outcome => outcome.IsSuccess);
        Assert.Equal(2, completed.Value!.Revision);
        var rows = await db.Set<SurveyTestPublicationBinding>().AsNoTracking().OrderBy(row => row.Revision).ToArrayAsync();
        Assert.Equal([first.Value.Id, completed.Value.Id], rows.Select(row => row.Id));
        Assert.Equal([initial.BranchGraphVersionId, next.BranchGraphVersionId], rows.Select(row => row.BranchGraphVersionId));
        Assert.All(rows, row =>
        {
            Assert.Equal(host.Tenant.Id, row.TenantId);
            Assert.Equal(host.Actor.Id, row.PublishedByUserId);
            Assert.Equal(initial.ReviewedLinearBinding!.PublicationId, row.LinearPublicationId);
        });
        var audits = await db.AuditLogs.Where(row => row.Action == AqSurveyManagementService.TestPublicationRepinAction)
            .ToArrayAsync();
        Assert.Equal(rows.Select(row => (Guid?)row.Id).Order(), audits.Select(row => row.EntityId).Order());
        Assert.All(audits, row => Assert.Equal(host.Actor.Id, row.ActorUserId));

        var manage = await db.Set<CapabilityGrant>().SingleAsync(row => row.SubjectUserId == host.Actor.Id &&
            row.ScopeId == host.Workspace.Id && row.CapabilityKey == "survey.manage");
        manage.ExpiresAt = DateTimeOffset.UtcNow.AddSeconds(-1);
        await db.SaveChangesAsync();
        var expiredPublisher = await RepinAsync(next with { ExpectedTestRevision = 2 });
        Assert.Equal("NotFound", expiredPublisher.ErrorDetail!.Code);
        manage.ExpiresAt = null;
        await db.SaveChangesAsync();

        var foreignTenant = await RepinAsync(next with { ExpectedTestRevision = 2 }, Guid.NewGuid());
        Assert.Equal("NotFound", foreignTenant.ErrorDetail!.Code);

        session.RevokedAt = DateTimeOffset.UtcNow;
        await db.SaveChangesAsync();
        var denied = await RepinAsync(next with { ExpectedTestRevision = 2 });
        Assert.Equal("AuthenticationRequired", denied.ErrorDetail!.Code);
        Assert.Equal(2, await db.Set<SurveyTestPublicationBinding>().CountAsync());
        session.RevokedAt = null;
        await db.SaveChangesAsync();

        var remove = await Assert.ThrowsAsync<PostgresException>(() => db.Set<SurveyTestPublicationBinding>()
            .Where(row => row.Id == first.Value.Id).ExecuteDeleteAsync());
        Assert.Equal(PostgresErrorCodes.CheckViolation, remove.SqlState);
        var rollback = await Assert.ThrowsAsync<PostgresException>(() => PostgreSqlMigrationTestDatabase.MigrateAsync(
            database, "20261206112201_AddSurveyWorkspaceAppearances"));
        Assert.Equal(PostgresErrorCodes.CheckViolation, rollback.SqlState);
        Assert.Contains("while it contains Test publication bindings", rollback.MessageText);
        await PostgreSqlMigrationTestDatabase.MigrateAsync(database);

        async Task<Result<AqTestPublicationSummary>> RepinAsync(AqRepinTestPublicationRequest command, Guid? tenantId = null)
        {
            await using var scope = host.Services.CreateAsyncScope();
            var services = scope.ServiceProvider;
            services.GetRequiredService<CurrentTenantService>().SetTenant(tenantId ?? host.Tenant.Id, host.Tenant.Slug);
            var accessor = services.GetRequiredService<IHttpContextAccessor>();
            var original = accessor.HttpContext;
            accessor.HttpContext = new DefaultHttpContext
            {
                RequestServices = services,
                User = new ClaimsPrincipal(new ClaimsIdentity([
                    new(ClaimTypes.NameIdentifier, host.Actor.Id.ToString("D")),
                    new("session_id", session.Id.ToString("D"))
                ], "SyntheticTest"))
            };
            try
            {
                return await services.GetRequiredService<AqSurveyManagementService>()
                    .RepinTestPublicationAsync(targetId, command, CancellationToken.None);
            }
            finally
            {
                accessor.HttpContext = original;
            }
        }
    }
}
