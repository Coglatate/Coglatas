using System.Net;
using System.Text.Json;
using Coglatas.Application.Auth;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Common.Tenancy;
using Coglatas.Application.Forms.SurveyManagement;
using Coglatas.Application.Tenancy;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using AdmissionHost = Coglatas.Tests.PostgreSql.ConversationAdmissionHostedHttpTests.AdmissionHost;

namespace Coglatas.Tests.Aq;

public sealed partial class AqOperatorHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task BootstrappedOnPremOwnerGrantsOwnSurveyAccessAndPublishesThroughHttp() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                const string forms = "/api/v1/core/forms";
                const string grants = "/api/tenant/capability-grants";
                const string email = "aq-bootstrap-owner@example.test";
                var password = "Synthetic!" + Guid.NewGuid().ToString("N");
                var settings = new Dictionary<string, string?>
                {
                    ["Tenancy:AppMode"] = "OnPremSingleTenant",
                    ["Tenancy:DefaultTenantSlug"] = "default",
                    ["Tenancy:TenantResolutionStrategy"] = "ConfigDefault",
                    ["Tenancy:AllowTenantSwitching"] = "false",
                    ["Tenancy:AllowDevelopmentHeaderTenantResolution"] = "false",
                    ["AQ:EnablePublicSurveys"] = "false"
                };
                await using var host = await AdmissionHost.CreateAsync(database, configurationOverrides: settings);
                Guid tenantId;
                Guid actorId;
                Guid workspaceId;
                // Exercise the production seed method against the actual migrated
                // default tenant, not a pre-granted browser-smoke identity.
                await using (var scope = host.Services.CreateAsyncScope())
                {
                    scope.ServiceProvider.GetRequiredService<CurrentTenantService>().SetPlatformScope();
                    var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
                    var tenant = await AppDbContextSeed.SeedDefaultTenantAsync(db, new TenancyOptions
                    {
                        AppMode = AppMode.OnPremSingleTenant, DefaultTenantSlug = "default"
                    });
                    tenantId = tenant.Id;
                    await AppDbContextSeed.SeedLocalAdminAsync(db,
                        scope.ServiceProvider.GetRequiredService<IPasswordHasher>(),
                        tenantId, email, password, "Synthetic AQ bootstrap owner");
                    var user = await db.Users.SingleAsync(row => row.Email == email);
                    actorId = user.Id;
                    var workspace = await db.Workspaces.SingleAsync(row =>
                        row.TenantId == tenantId && row.Slug == "default-workspace");
                    workspaceId = workspace.Id;
                    Assert.False(await db.Set<CapabilityGrant>().AnyAsync(row =>
                        row.TenantId == tenantId && row.SubjectUserId == actorId));
                }

                using var owner = AqPostgreSqlScenario.CreateGuestClient(host);
                using (var login = await AdmissionHost.PostAsync(owner, "/api/auth/login", new LoginRequest(email, password)))
                    Assert.Equal(HttpStatusCode.OK, login.StatusCode);
                using (var me = await owner.GetAsync("/api/auth/me"))
                {
                    Assert.Equal(HttpStatusCode.OK, me.StatusCode);
                    using var identity = JsonDocument.Parse(await me.Content.ReadAsStringAsync());
                    Assert.Equal(actorId, identity.RootElement.GetProperty("userId").GetGuid());
                }
                using (var tenant = await owner.GetAsync("/api/tenants/current"))
                {
                    Assert.Equal(HttpStatusCode.OK, tenant.StatusCode);
                    using var identity = JsonDocument.Parse(await tenant.Content.ReadAsStringAsync());
                    Assert.Equal(tenantId, identity.RootElement.GetProperty("tenantId").GetGuid());
                    Assert.False(identity.RootElement.GetProperty("isPlatformScope").GetBoolean());
                }
                using (var workspaces = await owner.GetAsync("/api/workspaces"))
                {
                    Assert.Equal(HttpStatusCode.OK, workspaces.StatusCode);
                    using var list = JsonDocument.Parse(await workspaces.Content.ReadAsStringAsync());
                    Assert.Equal(workspaceId, Assert.Single(list.RootElement.EnumerateArray()).GetProperty("id").GetGuid());
                }

                var accessRoute = $"/api/v1/core/forms/workspace-access?workspaceId={workspaceId:D}";
                var catalogue = $"/api/v1/core/workspaces/{workspaceId:D}/survey-forms";
                const string description = "Synthetic instructions for the first survey";
                var create = new AqCreateFormRequest(new("workspace", workspaceId), "survey", "Synthetic first form", description);
                Assert.False((await GetAsync(owner, accessRoute)).GetProperty("canOpenCatalogue").GetBoolean());
                Assert.Empty((await GetAsync(owner, grants)).EnumerateArray());
                using (var denied = await SendAsync(owner, HttpMethod.Post, forms, create))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);

                var edit = await WriteAsync(owner, HttpMethod.Post, grants,
                    new GrantCapabilityRequest(actorId, "survey.questions.edit", CapabilityScopeType.Workspace, workspaceId, null));
                Assert.Equal(actorId, edit.GetProperty("subjectUserId").GetGuid());
                Assert.Equal(workspaceId, edit.GetProperty("scopeId").GetGuid());
                var catalogueAccess = await GetAsync(owner, accessRoute);
                Assert.True(catalogueAccess.GetProperty("canOpenCatalogue").GetBoolean());
                Assert.False(catalogueAccess.TryGetProperty("canManageWorkspaceTemplates", out _));
                Assert.False(catalogueAccess.TryGetProperty("canManageTenantTemplates", out _));
                var access = Assert.IsType<AqWorkspaceSurveyAccess>(
                    catalogueAccess.Deserialize<AqWorkspaceSurveyAccess>(JsonSerializerOptions.Web));
                Assert.True(access.CanOpenCatalogue);
                Assert.False(access.CanManageWorkspaceTemplates);
                Assert.False(access.CanManageTenantTemplates);
                Assert.Empty((await GetAsync(owner, catalogue)).GetProperty("items").EnumerateArray());

                using (var oversized = await SendAsync(owner, HttpMethod.Post, forms, create with { Description = new string('a', 4001) }))
                    Assert.Equal(HttpStatusCode.BadRequest, oversized.StatusCode);
                var created = await WriteAsync(owner, HttpMethod.Post, forms, create, HttpStatusCode.Created);
                Assert.Equal(["id", "state", "versionNo"],
                    created.EnumerateObject().Select(property => property.Name).OrderBy(name => name, StringComparer.Ordinal));
                var createdDraft = Assert.IsType<AqFormCreated>(created.Deserialize<AqFormCreated>(JsonSerializerOptions.Web));
                Assert.NotEqual(Guid.Empty, createdDraft.Id);
                Assert.Equal("draft", createdDraft.State);
                Assert.Equal(1, createdDraft.VersionNo);
                var listed = Assert.Single((await GetAsync(owner, catalogue)).GetProperty("items").EnumerateArray());
                Assert.Equal(description, listed.GetProperty("description").GetString());
                var formId = createdDraft.Id;
                var workspaceFormRoute = catalogue + "/" + formId.ToString("D");
                var authorizedDraft = await GetAsync(owner, workspaceFormRoute);
                Assert.Equal(formId, authorizedDraft.GetProperty("id").GetGuid());
                Assert.Equal(description, authorizedDraft.GetProperty("description").GetString());
                Assert.False(authorizedDraft.GetProperty("canPublishFirstVersion").GetBoolean());
                using (var wrongWorkspace = await owner.GetAsync(
                    $"/api/v1/core/workspaces/{host.Workspace.Id:D}/survey-forms/{formId:D}"))
                    Assert.Equal(HttpStatusCode.NotFound, wrongWorkspace.StatusCode);

                var formRoute = forms + "/" + formId.ToString("D");
                var question = new AqFormField("first", "Synthetic first question", "text", true, null, null);
                var draft = await WriteAsync(owner, HttpMethod.Put, formRoute + "/question-draft",
                    new AqReplaceQuestionDraftRequest(0, [question]));
                var publish = new AqPublishQuestionVersionRequest(createdDraft.VersionNo,
                    "publish", null, null, null, ExpectedDraftRevision: draft.GetProperty("revision").GetInt64());
                using (var denied = await SendAsync(owner, HttpMethod.Post, formRoute + "/versions", publish))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);

                var manage = await WriteAsync(owner, HttpMethod.Post, grants,
                    new GrantCapabilityRequest(actorId, "survey.manage", CapabilityScopeType.Workspace, workspaceId, null));
                Assert.Equal(actorId, manage.GetProperty("subjectUserId").GetGuid());
                var publication = await WriteAsync(owner, HttpMethod.Post, formRoute + "/versions",
                    publish, HttpStatusCode.Created);
                Assert.Equal(1, publication.GetProperty("versionNo").GetInt64());
                var version = await GetAsync(owner, formRoute + "/versions/" + publication.GetProperty("id").GetGuid().ToString("D"));
                Assert.Equal("first", Assert.Single(version.GetProperty("fields").EnumerateArray()).GetProperty("fieldKey").GetString());

                // A different workspace and a revoked grant still fail closed.
                Assert.False((await GetAsync(owner,
                    $"/api/v1/core/forms/workspace-access?workspaceId={host.Workspace.Id:D}"))
                    .GetProperty("canOpenCatalogue").GetBoolean());
                await WriteAsync(owner, HttpMethod.Post,
                    grants + "/" + edit.GetProperty("id").GetGuid().ToString("D") + "/revoke", new { });
                Assert.False((await GetAsync(owner, accessRoute)).GetProperty("canOpenCatalogue").GetBoolean());
                using (var denied = await owner.GetAsync(catalogue))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);

                await using var persisted = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                var stored = await persisted.Set<CapabilityGrant>().AsNoTracking()
                    .Where(row => row.TenantId == tenantId && row.SubjectUserId == actorId).ToListAsync();
                Assert.Equal(2, stored.Count);
                Assert.All(stored, row => Assert.Equal(workspaceId, row.ScopeId));
                Assert.NotNull(Assert.Single(stored, row => row.CapabilityKey == "survey.questions.edit").RevokedAt);
                Assert.Null(Assert.Single(stored, row => row.CapabilityKey == "survey.manage").RevokedAt);
                Assert.Equal(2, await persisted.AuditLogs.CountAsync(row =>
                    row.TenantId == tenantId && row.Action == "CapabilityGranted"));
                Assert.Equal(1, await persisted.AuditLogs.CountAsync(row =>
                    row.TenantId == tenantId && row.Action == "CapabilityRevoked"));
            });
}
