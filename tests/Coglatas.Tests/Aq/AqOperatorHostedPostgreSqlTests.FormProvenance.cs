using System.Net;
using Coglatas.Application.Forms.SurveyManagement;
using Coglatas.Domain.Entities;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Tests.Aq;

public sealed partial class AqOperatorHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task TemplateInstantiationRollsBackDraftAndProvenanceWhenRequiredAuditFailsAtCommit() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, _) =>
        {
            const string formsRoute = "/api/v1/core/forms";
            const string action = "aq.form.template.instantiate";
            const string title = "Synthetic rollback candidate";
            await host.LoginAsync();
            await GrantOperatorAsync(database, host, project);

            var destination = new AqFormOwnerRequest("project", project.Id);
            var source = await WriteAsync(host.Client, HttpMethod.Post, formsRoute,
                new AqCreateFormRequest(destination, "survey", "Synthetic template source", null), HttpStatusCode.Created);
            var sourceId = source.GetProperty("id").GetGuid();
            var field = new AqFormField("question", "Original question", "text", true, null, null);
            var version = await WriteAsync(host.Client, HttpMethod.Post, $"{formsRoute}/{sourceId:D}/versions",
                new AqPublishQuestionVersionRequest(1, "publish", [field], null, null), HttpStatusCode.Created);
            var template = await WriteAsync(host.Client, HttpMethod.Post, "/api/v1/core/survey-templates",
                new AqTemplatePublishRequest(0, new(sourceId, version.GetProperty("id").GetGuid()),
                    "Synthetic audit rollback template", new("personal", host.Actor.Id)), HttpStatusCode.Created);
            var templateVersionId = template.GetProperty("versionId").GetGuid();
            var intentId = Guid.NewGuid();
            var request = new AqCreateFormRequest(destination, "survey", title, null,
                Template: new(template.GetProperty("id").GetGuid(), templateVersionId, intentId));

            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var forms = db.Set<FormDefinition>().AsNoTracking().Where(row => row.TenantId == project.TenantId);
            var drafts = db.Set<SurveyQuestionDraft>().AsNoTracking().Where(row => row.TenantId == project.TenantId);
            var instantiations = db.Set<SurveyTemplateInstantiation>().AsNoTracking()
                .Where(row => row.TenantId == project.TenantId && row.IntentId == intentId);
            var audits = db.AuditLogs.AsNoTracking()
                .Where(row => row.TenantId == project.TenantId && row.Action == action);
            var formCount = await forms.CountAsync();
            var draftCount = await drafts.CountAsync();

            await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                CREATE FUNCTION test_aq_template_audit_failure() RETURNS trigger LANGUAGE plpgsql AS $$
                BEGIN
                    RAISE EXCEPTION 'Synthetic required template audit failure' USING ERRCODE = '23514';
                END;
                $$;
                CREATE CONSTRAINT TRIGGER test_aq_template_audit_failure
                AFTER INSERT ON audit_logs DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
                WHEN (NEW."Action" = 'aq.form.template.instantiate')
                EXECUTE FUNCTION test_aq_template_audit_failure();
                """);
            try
            {
                using var rejected = await SendAsync(host.Client, HttpMethod.Post, formsRoute, request);
                Assert.Equal(HttpStatusCode.InternalServerError, rejected.StatusCode);
                Assert.DoesNotContain("Synthetic required template audit failure", await rejected.Content.ReadAsStringAsync());
                Assert.Equal(formCount, await forms.CountAsync());
                Assert.Equal(draftCount, await drafts.CountAsync());
                Assert.False(await instantiations.AnyAsync());
                Assert.False(await audits.AnyAsync());
            }
            finally
            {
                await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                    DROP TRIGGER test_aq_template_audit_failure ON audit_logs;
                    DROP FUNCTION test_aq_template_audit_failure();
                    """);
            }

            var recovered = await WriteAsync(host.Client, HttpMethod.Post, formsRoute, request, HttpStatusCode.Created);
            var recoveredId = recovered.GetProperty("id").GetGuid();
            var replay = await WriteAsync(host.Client, HttpMethod.Post, formsRoute, request, HttpStatusCode.Created);
            Assert.Equal(recoveredId, replay.GetProperty("id").GetGuid());

            var persisted = await forms.SingleAsync(row => row.Title == title);
            Assert.Equal(recoveredId, persisted.Id);
            Assert.Equal(project.Id, persisted.ProjectId);
            Assert.Equal(host.Actor.Id, persisted.CreatedByUserId);
            var draft = await drafts.SingleAsync(row => row.FormDefinitionId == recoveredId);
            Assert.Equal("Original question", Assert.Single(draft.ReadQuestions()).Field.Label);
            var provenance = await instantiations.SingleAsync();
            Assert.Equal(recoveredId, provenance.FormId);
            Assert.Equal(templateVersionId, provenance.TemplateVersionId);
            Assert.Equal(host.Actor.Id, provenance.ActorId);
            var audit = await audits.SingleAsync();
            Assert.Equal(recoveredId, audit.EntityId);
            Assert.Equal(host.Actor.Id, audit.ActorUserId);
            Assert.Equal(formCount + 1, await forms.CountAsync());
            Assert.Equal(draftCount + 1, await drafts.CountAsync());
        });
}
