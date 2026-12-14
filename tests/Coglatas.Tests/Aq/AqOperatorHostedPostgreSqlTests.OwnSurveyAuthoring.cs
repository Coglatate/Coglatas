using System.Net;
using Coglatas.Application.Forms.SurveyManagement;
using Coglatas.Application.Tenancy;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;
using AdmissionHost = Coglatas.Tests.PostgreSql.ConversationAdmissionHostedHttpTests.AdmissionHost;

namespace Coglatas.Tests.Aq;

public sealed partial class AqOperatorHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task DedicatedOwnSurveyGrantAllowsOnlyOwnBasicWorkspaceAuthoring() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var host = await AdmissionHost.CreateAsync(database, environmentName: "Test");
                await host.LoginAsync();
                await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                var membership = await db.WorkspaceMembers.SingleAsync(row =>
                    row.WorkspaceId == host.Workspace.Id && row.UserId == host.Actor.Id);
                membership.Role = WorkspaceRole.Member;
                var other = FormDefinition.Create(host.Tenant.Id, host.Recipient.Id, host.Workspace.Id,
                    null, null, FormPurpose.Survey, "Other private survey");
                db.Add(other);
                await db.SaveChangesAsync();

                var catalogue = $"/api/v1/core/workspaces/{host.Workspace.Id:D}/survey-forms";
                const string formsRoute = "/api/v1/core/forms";
                var request = new AqCreateFormRequest(new("workspace", host.Workspace.Id),
                    "survey", "Own survey", null);
                using (var denied = await SendAsync(host.Client, HttpMethod.Post, formsRoute, request))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                var grant = new CapabilityGrant
                {
                    TenantId = host.Tenant.Id, SubjectUserId = host.Actor.Id, GrantedByUserId = host.Actor.Id,
                    CapabilityKey = CapabilityKeys.SurveyOwnAuthor, ScopeType = CapabilityScopeType.Workspace,
                    ScopeId = host.Workspace.Id, GrantedAt = DateTimeOffset.UtcNow.AddMinutes(-1)
                };
                db.Add(grant);
                await db.SaveChangesAsync();

                Assert.Empty((await GetAsync(host.Client, catalogue)).GetProperty("items").EnumerateArray());
                var created = await WriteAsync(host.Client, HttpMethod.Post, formsRoute, request, HttpStatusCode.Created);
                var id = created.GetProperty("id").GetGuid();
                var own = formsRoute + "/" + id.ToString("D");
                var foreign = formsRoute + "/" + other.Id.ToString("D");
                var listed = Assert.Single((await GetAsync(host.Client, catalogue)).GetProperty("items").EnumerateArray());
                Assert.Equal(id, listed.GetProperty("id").GetGuid());
                Assert.True(listed.GetProperty("createdByCurrentActor").GetBoolean());
                Assert.False(listed.GetProperty("canPublishFirstVersion").GetBoolean());
                Assert.Equal(id, (await GetAsync(host.Client, catalogue + "/" + id.ToString("D"))).GetProperty("id").GetGuid());
                using (var denied = await host.Client.GetAsync(catalogue + "/" + other.Id.ToString("D")))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                using (var denied = await host.Client.GetAsync(foreign + "/question-draft"))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                var change = new AqUpdateWorkspaceSurveyMetadataRequest("Own survey", null, "Edited own survey", null);
                var updated = await WriteAsync(host.Client, HttpMethod.Patch, own + "/metadata", change);
                Assert.Equal("Edited own survey", updated.GetProperty("title").GetString());
                using (var denied = await SendAsync(host.Client, HttpMethod.Patch, foreign + "/metadata", change))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                var question = new AqFormField("own", "Question", "text", true, null, null);
                var draftRequest = new AqReplaceQuestionDraftRequest(0, [question]);
                var draft = await WriteAsync(host.Client, HttpMethod.Put, own + "/question-draft", draftRequest);
                Assert.True(draft.GetProperty("revision").GetInt64() > 0);
                using (var denied = await SendAsync(host.Client, HttpMethod.Put, foreign + "/question-draft", draftRequest))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                using (var denied = await SendAsync(host.Client, HttpMethod.Post, formsRoute,
                    request with { Owner = new("workspace", Guid.NewGuid()) }))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                using (var denied = await SendAsync(host.Client, HttpMethod.Post, formsRoute,
                    request with { Owner = new("project", Guid.NewGuid()) }))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                using (var denied = await host.Client.GetAsync(own + "/workspace-publication"))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);

                grant.RevokedAt = DateTimeOffset.UtcNow;
                await db.SaveChangesAsync();
                using (var denied = await host.Client.GetAsync(catalogue))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                using (var denied = await host.Client.GetAsync(own + "/question-draft"))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                using (var denied = await SendAsync(host.Client, HttpMethod.Post, formsRoute, request))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                grant.RevokedAt = null;
                membership.Status = MembershipStatus.Suspended;
                await db.SaveChangesAsync();
                using (var denied = await host.Client.GetAsync(catalogue))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                using (var denied = await host.Client.GetAsync(own + "/question-draft"))
                    Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);

                var persisted = await db.Set<FormDefinition>().AsNoTracking().SingleAsync(row => row.Id == id);
                Assert.Equal(host.Actor.Id, persisted.CreatedByUserId);
                Assert.Equal(host.Workspace.Id, persisted.WorkspaceId);
                Assert.Equal("Edited own survey", persisted.Title);
                Assert.Equal("Other private survey", (await db.Set<FormDefinition>().AsNoTracking()
                    .SingleAsync(row => row.Id == other.Id)).Title);
            });
}
