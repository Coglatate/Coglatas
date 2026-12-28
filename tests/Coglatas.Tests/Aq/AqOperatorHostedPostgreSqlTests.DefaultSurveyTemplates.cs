using System.Net;
using System.Text.Json;
using Coglatas.Application.Forms.SurveyManagement;
using Coglatas.Application.Realtime;
using Coglatas.Application.Tenancy;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;
using AdmissionHost = Coglatas.Tests.PostgreSql.ConversationAdmissionHostedHttpTests.AdmissionHost;

namespace Coglatas.Tests.Aq;

public sealed partial class AqOperatorHostedPostgreSqlTests
{
    private const string DefaultFormsRoute = "/api/v1/core/forms";
    private const string DefaultTemplatesRoute = "/api/v1/core/survey-templates";

    [PostgreSqlFact]
    public Task DefaultSurveyTemplatePoliciesInheritOverrideDisableAndPinPublishedVersions() =>
        WithDefaultTemplateHostAsync(async (host, db) =>
        {
            var workspace = new AqFormOwnerRequest("workspace", host.Workspace.Id);
            var tenant = new AqFormOwnerRequest("tenant", host.Tenant.Id);
            var tenantTemplate = await PublishDefaultTemplateAsync(host, workspace, tenant, "Tenant original");
            var workspaceTemplate = await PublishDefaultTemplateAsync(host, workspace, workspace, "Workspace original");

            var originalBlank = await CreateDefaultDraftAsync(host.Client, workspace, "Existing blank");
            var originalBlankId = originalBlank.GetProperty("id").GetGuid();
            Assert.Empty((await GetAsync(host.Client,
                $"{DefaultFormsRoute}/{originalBlankId:D}/question-draft")).GetProperty("questions").EnumerateArray());

            var tenantPolicy = await SetDefaultPolicyAsync(host.Client, tenant, 0, "default", tenantTemplate);
            var tenantWire = await GetAsync(host.Client, DefaultTemplatePolicyRoute(tenant));
            var configured = Assert.IsType<AqDefaultTemplateSettings>(
                tenantWire.Deserialize<AqDefaultTemplateSettings>(JsonSerializerOptions.Web));
            Assert.Equal("default", configured.Mode);
            Assert.Equal(tenantPolicy.GetProperty("revision").GetInt64(), configured.Revision);
            Assert.Equal(tenantTemplate.Id, configured.TemplateId);
            Assert.Equal(tenantTemplate.VersionId, configured.TemplateVersionId);
            Assert.Equal("Tenant original", configured.TemplateTitle);
            Assert.Equal("Tenant original", configured.TemplateVersionTitle);
            Assert.Equal(1L, configured.TemplateVersionNumber);
            Assert.True(configured.Available);
            var workspaceWire = await GetAsync(host.Client, DefaultTemplatePolicyRoute(workspace));
            var inheritedPolicyWire = Assert.IsType<AqDefaultTemplateSettings>(
                workspaceWire.Deserialize<AqDefaultTemplateSettings>(JsonSerializerOptions.Web));
            Assert.Equal("inherit", inheritedPolicyWire.Mode);
            Assert.Null(inheritedPolicyWire.TemplateId);
            var effective = inheritedPolicyWire.Effective;
            Assert.Equal("tenant", effective.Scope);
            Assert.Equal("default", effective.Mode);
            Assert.Equal(configured.TemplateId, effective.TemplateId);
            Assert.Equal(configured.TemplateVersionId, effective.TemplateVersionId);
            Assert.Equal(configured.TemplateTitle, effective.TemplateTitle);
            Assert.Equal(configured.TemplateVersionTitle, effective.TemplateVersionTitle);
            Assert.Equal(configured.TemplateVersionNumber, effective.TemplateVersionNumber);
            Assert.True(effective.Available);
            await AssertTemplateErrorAsync(await SendAsync(host.Client, HttpMethod.Put, DefaultTemplatePolicyRoute(tenant),
                new AqDefaultTemplateUpdateRequest(0, "disabled")), "RowVersionConflict");
            var inherited = await CreateDefaultDraftAsync(host.Client, workspace, "Inherited tenant policy");
            var inheritedId = inherited.GetProperty("id").GetGuid();
            await AssertDefaultDraftAsync(db, inheritedId, tenantTemplate, "Tenant original");

            var workspacePolicy = await SetDefaultPolicyAsync(host.Client, workspace, 0, "default", workspaceTemplate);
            var overridden = await CreateDefaultDraftAsync(host.Client, workspace, "Workspace override");
            await AssertDefaultDraftAsync(db, overridden.GetProperty("id").GetGuid(), workspaceTemplate, "Workspace original");

            var disabled = await SetDefaultPolicyAsync(host.Client, workspace, workspacePolicy.GetProperty("revision").GetInt64(),
                "disabled");
            var blank = await CreateDefaultDraftAsync(host.Client, workspace, "Workspace disables inheritance");
            var blankId = blank.GetProperty("id").GetGuid();
            Assert.Empty((await GetAsync(host.Client,
                $"{DefaultFormsRoute}/{blankId:D}/question-draft")).GetProperty("questions").EnumerateArray());

            await SetDefaultPolicyAsync(host.Client, workspace, disabled.GetProperty("revision").GetInt64(), "inherit");
            var replacement = await PublishDefaultSourceAsync(host.Client, workspace, "Tenant newer");
            var newer = await WriteAsync(host.Client, HttpMethod.Post,
                $"{DefaultTemplatesRoute}/{tenantTemplate.Id:D}/versions",
                new AqTemplatePublishRequest(1, replacement, "Newer version"), HttpStatusCode.Created);
            Assert.NotEqual(tenantTemplate.VersionId, newer.GetProperty("versionId").GetGuid());
            var pinned = await CreateDefaultDraftAsync(host.Client, workspace, "Pinned version still used");
            await AssertDefaultDraftAsync(db, pinned.GetProperty("id").GetGuid(), tenantTemplate, "Tenant original");

            await SetDefaultPolicyAsync(host.Client, tenant, tenantPolicy.GetProperty("revision").GetInt64(), "required",
                tenantTemplate);
            var inheritedPolicy = await GetAsync(host.Client, DefaultTemplatePolicyRoute(workspace));
            await SetDefaultPolicyAsync(host.Client, workspace, inheritedPolicy.GetProperty("revision").GetInt64(), "disabled");
            using (var blankOverride = await SendAsync(host.Client, HttpMethod.Post, DefaultFormsRoute,
                new { owner = workspace, purpose = "survey", title = "Required override", skipDefaultTemplate = true }))
                Assert.False(blankOverride.IsSuccessStatusCode);
            using (var arbitrary = await SendAsync(host.Client, HttpMethod.Post, DefaultFormsRoute,
                new AqCreateFormRequest(workspace, "survey", "Required arbitrary alternative", null,
                    Template: new(workspaceTemplate.Id, workspaceTemplate.VersionId, Guid.NewGuid()))))
                Assert.False(arbitrary.IsSuccessStatusCode);

            var required = await CreateDefaultDraftAsync(host.Client, workspace, "Tenant required over disabled workspace");
            await AssertDefaultDraftAsync(db, required.GetProperty("id").GetGuid(), tenantTemplate, "Tenant original");
            await AssertDefaultDraftAsync(db, inheritedId, tenantTemplate, "Tenant original");
            Assert.Empty((await GetAsync(host.Client,
                $"{DefaultFormsRoute}/{originalBlankId:D}/question-draft")).GetProperty("questions").EnumerateArray());
            await WriteAsync(host.Client, HttpMethod.Post, $"{DefaultTemplatesRoute}/{tenantTemplate.Id:D}/retire",
                new AqTemplateRetireRequest(2));
            await AssertTemplateErrorAsync(await SendAsync(host.Client, HttpMethod.Post, DefaultFormsRoute,
                new { owner = workspace, purpose = "survey", title = "Unavailable required default", creationIntentId = Guid.NewGuid() }),
                "DefaultTemplateUnavailable");
            Assert.False(await db.Set<FormDefinition>().AnyAsync(row => row.Title == "Unavailable required default"));
            await AssertDefaultDraftAsync(db, inheritedId, tenantTemplate, "Tenant original");
        });

    [PostgreSqlFact]
    public Task SharedLinkLearnerCanInstantiateOnlyTheAuthorizedDefaultAndReplayItsCreation() =>
        WithDefaultTemplateHostAsync(async (host, db) =>
        {
            var workspace = new AqFormOwnerRequest("workspace", host.Workspace.Id);
            var configured = await PublishDefaultTemplateAsync(host, workspace, workspace, "Workspace starting question");
            await SetDefaultPolicyAsync(host.Client, workspace, 0, "default", configured);

            var link = await WriteAsync(host.Client, HttpMethod.Post, $"/api/workspaces/{host.Workspace.Id:D}/registration-links",
                new { registrationLimit = 2, validForDays = 7, enableOwnSurveyAuthoring = true }, HttpStatusCode.Created);
            var token = link.GetProperty("token").GetString()!;
            using var learner = AqPostgreSqlScenario.CreateGuestClient(host);
            using var peer = AqPostgreSqlScenario.CreateGuestClient(host);
            var learnerId = await RegisterDefaultTemplateLearnerAsync(learner, host, token);
            await RegisterDefaultTemplateLearnerAsync(peer, host, token);

            var workspaceAccess = await GetAsync(learner,
                $"{DefaultFormsRoute}/workspace-access?workspaceId={host.Workspace.Id:D}");
            var authorAccess = Assert.IsType<AqWorkspaceSurveyAccess>(
                workspaceAccess.Deserialize<AqWorkspaceSurveyAccess>(JsonSerializerOptions.Web));
            Assert.True(authorAccess.OnlyOwnAuthoring);
            Assert.True(authorAccess.DefaultTemplateAvailable);
            Assert.Equal("default", authorAccess.DefaultTemplateMode);
            Assert.False(authorAccess.CanSkipDefaultTemplate);
            Assert.False(authorAccess.CanManageWorkspaceTemplates);
            Assert.False(authorAccess.CanManageTenantTemplates);
            Assert.False(workspaceAccess.TryGetProperty("templateId", out _));
            Assert.False(workspaceAccess.TryGetProperty("templateVersionId", out _));
            using (var readPolicy = await learner.GetAsync(DefaultTemplatePolicyRoute(workspace)))
                Assert.Equal(HttpStatusCode.NotFound, readPolicy.StatusCode);
            using (var changePolicy = await SendAsync(learner, HttpMethod.Put, DefaultTemplatePolicyRoute(workspace),
                new { expectedRevision = 1L, mode = "disabled" }))
                Assert.Equal(HttpStatusCode.NotFound, changePolicy.StatusCode);
            using (var preview = await learner.GetAsync(
                $"{DefaultTemplatesRoute}/{configured.Id:D}/versions/{configured.VersionId:D}"))
                Assert.Equal(HttpStatusCode.NotFound, preview.StatusCode);
            using (var arbitrary = await SendAsync(learner, HttpMethod.Post, DefaultFormsRoute,
                new AqCreateFormRequest(workspace, "survey", "Explicit library use", null,
                    Template: new(configured.Id, configured.VersionId, Guid.NewGuid()))))
                Assert.Equal(HttpStatusCode.NotFound, arbitrary.StatusCode);
            using (var bypass = await SendAsync(learner, HttpMethod.Post, DefaultFormsRoute,
                new { owner = workspace, purpose = "survey", title = "Bypass default", skipDefaultTemplate = true }))
                Assert.False(bypass.IsSuccessStatusCode);

            var request = new
            {
                owner = workspace,
                purpose = "survey",
                title = "Learner draft",
                creationIntentId = Guid.NewGuid()
            };
            var created = await WriteAsync(learner, HttpMethod.Post, DefaultFormsRoute, request, HttpStatusCode.Created);
            var id = created.GetProperty("id").GetGuid();
            var policy = await GetAsync(host.Client, DefaultTemplatePolicyRoute(workspace));
            await SetDefaultPolicyAsync(host.Client, workspace, policy.GetProperty("revision").GetInt64(), "disabled");
            var repeated = await WriteAsync(learner, HttpMethod.Post, DefaultFormsRoute, request, HttpStatusCode.Created);
            Assert.Equal(id, repeated.GetProperty("id").GetGuid());
            using (var changed = await SendAsync(learner, HttpMethod.Post, DefaultFormsRoute, request with { title = "Intent reused" }))
                Assert.Equal(HttpStatusCode.Conflict, changed.StatusCode);

            var form = await db.Set<FormDefinition>().AsNoTracking().SingleAsync(row => row.Id == id);
            Assert.Equal(learnerId, form.CreatedByUserId);
            Assert.Equal(host.Workspace.Id, form.WorkspaceId);
            await AssertDefaultDraftAsync(db, id, configured, "Workspace starting question");
            var audit = Assert.Single(await db.AuditLogs.AsNoTracking().Where(row =>
                row.EntityId == id && row.Action == "aq.form.template.instantiate").ToListAsync());
            Assert.Equal(learnerId, audit.ActorUserId);
            using (var details = JsonDocument.Parse(audit.MetadataJson!))
            {
                Assert.True(details.RootElement.GetProperty("appliedDefault").GetBoolean());
                Assert.Equal(configured.VersionId, details.RootElement.GetProperty("templateVersionId").GetGuid());
            }
            Assert.Single(await db.OutboxEvents.AsNoTracking().Where(row =>
                row.AggregateId == id && row.EventType == RealtimeEventCatalog.WorkspaceDraftInvalidated).ToListAsync());
            var grants = await db.Set<CapabilityGrant>().AsNoTracking().Where(row => row.SubjectUserId == learnerId).ToListAsync();
            var grant = Assert.Single(grants);
            Assert.Equal(CapabilityKeys.SurveyOwnAuthor, grant.CapabilityKey);
            Assert.Equal(host.Workspace.Id, grant.ScopeId);
            Assert.Equal(WorkspaceRole.Member, await db.WorkspaceMembers.AsNoTracking()
                .Where(row => row.WorkspaceId == host.Workspace.Id && row.UserId == learnerId)
                .Select(row => row.Role).SingleAsync());
            using var denied = await peer.GetAsync($"{DefaultFormsRoute}/{id:D}/question-draft");
            Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);

            var stored = await GetAsync(learner, $"{DefaultFormsRoute}/{id:D}/question-draft");
            var seeded = Assert.Single(stored.GetProperty("questions").EnumerateArray()).GetProperty("field");
            var originalField = Assert.IsType<AqFormField>(seeded.Deserialize<AqFormField>(JsonSerializerOptions.Web));
            var editedField = originalField with { Label = "Edited by learner" };
            var draft = await WriteAsync(learner, HttpMethod.Put, $"{DefaultFormsRoute}/{id:D}/question-draft",
                new AqReplaceQuestionDraftRequest(stored.GetProperty("revision").GetInt64(), [editedField]));
            var published = await WriteAsync(learner, HttpMethod.Post, $"{DefaultFormsRoute}/{id:D}/versions",
                new AqPublishQuestionVersionRequest(created.GetProperty("versionNo").GetInt64(), "publish",
                    null, null, null, ExpectedDraftRevision: draft.GetProperty("revision").GetInt64()), HttpStatusCode.Created);
            Assert.NotEqual(Guid.Empty, published.GetProperty("id").GetGuid());
            Assert.Single(await db.Set<SurveyTemplateInstantiation>().AsNoTracking().Where(row => row.FormId == id).ToListAsync());
        });

    [PostgreSqlFact]
    public Task DefaultTemplatePersistenceFailureRollsBackTheDraftIntentAuditAndOutbox() =>
        WithDefaultTemplateHostAsync(async (host, db) =>
        {
            var workspace = new AqFormOwnerRequest("workspace", host.Workspace.Id);
            var tenant = new AqFormOwnerRequest("tenant", host.Tenant.Id);
            var configured = await PublishDefaultTemplateAsync(host, workspace, tenant, "Required tenant template");
            var wrongTenant = await db.TenantUsers.AsNoTracking().Where(row => row.UserId == host.ForeignRecipient.Id)
                .Select(row => row.TenantId).SingleAsync();
            var foreignWorkspace = new Workspace
            {
                TenantId = wrongTenant,
                Name = "Foreign template source",
                Slug = "foreign-template-source",
                CreatedByUserId = host.ForeignRecipient.Id
            };
            var foreignForm = FormDefinition.Create(wrongTenant, host.ForeignRecipient.Id, foreignWorkspace.Id,
                null, null, FormPurpose.Survey, "Foreign template source");
            var now = DateTimeOffset.UtcNow;
            var foreignVersion = FormVersion.Publish(foreignForm, 1,
                [new SurveyField("foreign", "Foreign question", SurveyFieldType.Text, true, [])], now);
            var foreignTemplate = SurveyTemplate.Create(wrongTenant, SurveyTemplateScope.Tenant, wrongTenant);
            var foreignTemplateVersion = foreignTemplate.Publish(0, foreignVersion, "Foreign template", now);
            db.AddRange(foreignWorkspace, foreignForm, foreignVersion, foreignTemplate, foreignTemplateVersion);
            await db.SaveChangesAsync();

            await AssertTemplateErrorAsync(await SendAsync(host.Client, HttpMethod.Put, DefaultTemplatePolicyRoute(tenant),
                new AqDefaultTemplateUpdateRequest(0, "required", foreignTemplate.Id, foreignTemplateVersion.Id)),
                "DefaultTemplateUnavailable");
            await AssertTemplateErrorAsync(await SendAsync(host.Client, HttpMethod.Put, DefaultTemplatePolicyRoute(tenant),
                new AqDefaultTemplateUpdateRequest(0, "required", configured.Id, Guid.NewGuid())),
                "DefaultTemplateUnavailable");
            await SetDefaultPolicyAsync(host.Client, tenant, 0, "required", configured);

            var intent = Guid.NewGuid();
            await db.Database.ExecuteSqlRawAsync("""
                ALTER TABLE survey_template_instantiations
                ADD CONSTRAINT ck_test_default_template_rollback CHECK (FALSE) NOT VALID;
                """);
            var draftCount = await db.Set<SurveyQuestionDraft>().CountAsync();
            var auditCount = await db.AuditLogs.CountAsync(row => row.Action == "aq.form.template.instantiate");
            var outboxCount = await db.OutboxEvents.CountAsync(row => row.EventType == RealtimeEventCatalog.WorkspaceDraftInvalidated);
            var request = new { owner = workspace, purpose = "survey", title = "Rollback draft", creationIntentId = intent };
            using var failure = await SendAsync(host.Client, HttpMethod.Post, DefaultFormsRoute, request);
            Assert.Equal(HttpStatusCode.InternalServerError, failure.StatusCode);
            Assert.False(await db.Set<FormDefinition>().AnyAsync(row => row.Title == request.title));
            Assert.False(await db.Set<SurveyCreationIntent>().AnyAsync(row => row.IntentId == intent));
            Assert.False(await db.Set<SurveyTemplateInstantiation>().AnyAsync(row => row.IntentId == intent));
            Assert.Equal(draftCount, await db.Set<SurveyQuestionDraft>().CountAsync());
            Assert.Equal(auditCount, await db.AuditLogs.CountAsync(row => row.Action == "aq.form.template.instantiate"));
            Assert.Equal(outboxCount,
                await db.OutboxEvents.CountAsync(row => row.EventType == RealtimeEventCatalog.WorkspaceDraftInvalidated));

            await db.Database.ExecuteSqlRawAsync(
                "ALTER TABLE survey_template_instantiations DROP CONSTRAINT ck_test_default_template_rollback;");
            var retry = await WriteAsync(host.Client, HttpMethod.Post, DefaultFormsRoute, request, HttpStatusCode.Created);
            await AssertDefaultDraftAsync(db, retry.GetProperty("id").GetGuid(), configured, "Required tenant template");
        });

    private static Task WithDefaultTemplateHostAsync(Func<AdmissionHost, AppDbContext, Task> exercise) =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var host = await AdmissionHost.CreateAsync(database, environmentName: "Test",
                    configurationOverrides: new Dictionary<string, string?> { ["AQ:EnablePublicSurveys"] = "true" });
                await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                var tenantMember = await db.TenantUsers.SingleAsync(row => row.TenantId == host.Tenant.Id && row.UserId == host.Actor.Id);
                tenantMember.Role = TenantUserRole.Admin;
                var workspaceMember = await db.WorkspaceMembers.SingleAsync(row =>
                    row.WorkspaceId == host.Workspace.Id && row.UserId == host.Actor.Id);
                workspaceMember.Role = WorkspaceRole.Admin;
                foreach (var capability in new[] { AqManagedEventAuthorization.ManageCapability, "survey.questions.edit" })
                {
                    db.Add(new CapabilityGrant
                    {
                        TenantId = host.Tenant.Id,
                        SubjectUserId = host.Actor.Id,
                        GrantedByUserId = host.Actor.Id,
                        CapabilityKey = capability,
                        ScopeType = CapabilityScopeType.Workspace,
                        ScopeId = host.Workspace.Id,
                        GrantedAt = DateTimeOffset.UtcNow.AddMinutes(-1)
                    });
                }
                await db.SaveChangesAsync();
                await host.LoginAsync();
                await exercise(host, db);
            });

    private static async Task<TemplateVersionKey> PublishDefaultTemplateAsync(
        AdmissionHost host, AqFormOwnerRequest workspace, AqFormOwnerRequest owner, string label)
    {
        var source = await PublishDefaultSourceAsync(host.Client, workspace, label);
        var created = await WriteAsync(host.Client, HttpMethod.Post, DefaultTemplatesRoute,
            new AqTemplatePublishRequest(0, source, label, owner), HttpStatusCode.Created);
        return new(created.GetProperty("id").GetGuid(), created.GetProperty("versionId").GetGuid());
    }

    private static async Task<AqFormCopySource> PublishDefaultSourceAsync(HttpClient client, AqFormOwnerRequest workspace, string label)
    {
        var source = await WriteAsync(client, HttpMethod.Post, DefaultFormsRoute,
            new { owner = workspace, purpose = "survey", title = label, skipDefaultTemplate = true }, HttpStatusCode.Created);
        var id = source.GetProperty("id").GetGuid();
        var section = new SurveySection("source-section", "Original section");
        var field = new AqFormField("source-field", label, "singleChoice", true, [new("source-option", "Original answer")],
            new(Section: section));
        var version = await WriteAsync(client, HttpMethod.Post, $"{DefaultFormsRoute}/{id:D}/versions",
            new AqPublishQuestionVersionRequest(source.GetProperty("versionNo").GetInt64(), "publish", [field], null, null),
            HttpStatusCode.Created);
        return new(id, version.GetProperty("id").GetGuid());
    }

    private static Task<JsonElement> CreateDefaultDraftAsync(HttpClient client, AqFormOwnerRequest owner, string title) =>
        WriteAsync(client, HttpMethod.Post, DefaultFormsRoute,
            new { owner, purpose = "survey", title, creationIntentId = Guid.NewGuid() }, HttpStatusCode.Created);

    private static string DefaultTemplatePolicyRoute(AqFormOwnerRequest scope) =>
        $"{DefaultFormsRoute}/survey-template-defaults/{scope.ScopeType}/{scope.ScopeId:D}";

    private static Task<JsonElement> SetDefaultPolicyAsync(HttpClient client, AqFormOwnerRequest scope,
        long expectedRevision, string mode, TemplateVersionKey? template = null) =>
        WriteAsync(client, HttpMethod.Put, DefaultTemplatePolicyRoute(scope),
            new { expectedRevision, mode, templateId = template?.Id, templateVersionId = template?.VersionId });

    private static async Task AssertTemplateErrorAsync(HttpResponseMessage response, string expectedCode)
    {
        using (response)
        {
            Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
            using var payload = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
            Assert.Equal(expectedCode, payload.RootElement.GetProperty("error").GetProperty("code").GetString());
        }
    }

    private static async Task AssertDefaultDraftAsync(AppDbContext db, Guid formId,
        TemplateVersionKey source, string expectedLabel)
    {
        var draft = await db.Set<SurveyQuestionDraft>().AsNoTracking().SingleAsync(row => row.FormDefinitionId == formId);
        var field = Assert.Single(draft.ReadQuestions()).Field;
        Assert.Equal(expectedLabel, field.Label);
        Assert.True(field.Required);
        Assert.NotEqual("source-field", field.FieldKey);
        var option = Assert.Single(field.Options);
        Assert.Equal("Original answer", option.Label);
        Assert.NotEqual("source-option", option.OptionKey);
        var section = Assert.IsType<SurveySection>(field.Constraints?.Section);
        Assert.Equal("Original section", section.Label);
        Assert.NotEqual("source-section", section.SectionKey);
        var instance = await db.Set<SurveyTemplateInstantiation>().AsNoTracking().SingleAsync(row => row.FormId == formId);
        Assert.Equal(source.VersionId, instance.TemplateVersionId);
    }

    private static async Task<Guid> RegisterDefaultTemplateLearnerAsync(HttpClient learner, AdmissionHost host, string token)
    {
        learner.DefaultRequestHeaders.Add("X-Tenant-Slug", host.Tenant.Slug);
        using var registered = await AdmissionHost.PostAsync(learner, "/api/auth/register-by-shared-link", new
        {
            token,
            tenantId = host.Tenant.Id,
            displayName = "Synthetic learner",
            email = $"default-template-{Guid.NewGuid():N}@example.test",
            password = AdmissionHost.Password
        });
        Assert.Equal(HttpStatusCode.OK, registered.StatusCode);
        using var current = await learner.GetAsync("/api/auth/me");
        Assert.Equal(HttpStatusCode.OK, current.StatusCode);
        using var json = JsonDocument.Parse(await current.Content.ReadAsStringAsync());
        return json.RootElement.GetProperty("userId").GetGuid();
    }

    private sealed record TemplateVersionKey(Guid Id, Guid VersionId);
}

