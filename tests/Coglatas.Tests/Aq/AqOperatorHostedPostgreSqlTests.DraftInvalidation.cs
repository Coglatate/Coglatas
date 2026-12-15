using System.Net;
using System.Text.Json;
using Coglatas.Application.Common;
using Coglatas.Application.Common.Tenancy;
using Coglatas.Application.Forms.SurveyManagement;
using Coglatas.Application.Realtime;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using AdmissionHost = Coglatas.Tests.PostgreSql.ConversationAdmissionHostedHttpTests.AdmissionHost;

namespace Coglatas.Tests.Aq;

public sealed partial class AqOperatorHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task WorkspaceEditorPresenceRequiresCurrentEditorAuthorityForTheExactForm() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var host = await AdmissionHost.CreateAsync(database);
                await host.LoginAsync();
                await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                var membership = await db.WorkspaceMembers.SingleAsync(row =>
                    row.WorkspaceId == host.Workspace.Id && row.UserId == host.Actor.Id);
                membership.Role = WorkspaceRole.Admin;
                var editGrant = new CapabilityGrant
                {
                    TenantId = host.Tenant.Id,
                    SubjectUserId = host.Actor.Id,
                    GrantedByUserId = host.Actor.Id,
                    CapabilityKey = "survey.questions.edit",
                    ScopeType = CapabilityScopeType.Workspace,
                    ScopeId = host.Workspace.Id,
                    GrantedAt = DateTimeOffset.UtcNow.AddMinutes(-1)
                };
                db.Add(editGrant);
                await db.SaveChangesAsync();

                var draft = await WriteAsync(host.Client, HttpMethod.Post, "/api/v1/core/forms",
                    new AqCreateFormRequest(new("workspace", host.Workspace.Id), "survey", "Presence scope", null),
                    HttpStatusCode.Created);
                var formId = draft.GetProperty("id").GetGuid();
                await using var scope = host.Services.CreateAsyncScope();
                scope.ServiceProvider.GetRequiredService<CurrentTenantService>().SetTenant(host.Tenant.Id, host.Tenant.Slug);
                var surveys = scope.ServiceProvider.GetRequiredService<AqSurveyManagementService>();
                var tenantId = host.Tenant.Id;
                var actorId = host.Actor.Id;
                var workspaceId = host.Workspace.Id;

                Assert.True(await surveys.CanShareWorkspaceEditorPresenceAsync(tenantId, actorId, workspaceId, formId, CancellationToken.None));
                Assert.False(await surveys.CanShareWorkspaceEditorPresenceAsync(tenantId, host.Recipient.Id, workspaceId, formId, CancellationToken.None));
                Assert.False(await surveys.CanShareWorkspaceEditorPresenceAsync(Guid.NewGuid(), actorId, workspaceId, formId, CancellationToken.None));
                Assert.False(await surveys.CanShareWorkspaceEditorPresenceAsync(tenantId, actorId, Guid.NewGuid(), formId, CancellationToken.None));
                Assert.False(await surveys.CanShareWorkspaceEditorPresenceAsync(tenantId, actorId, workspaceId, Guid.NewGuid(), CancellationToken.None));

                editGrant.RevokedAt = DateTimeOffset.UtcNow;
                await db.SaveChangesAsync();
                Assert.False(await surveys.CanShareWorkspaceEditorPresenceAsync(tenantId, actorId, workspaceId, formId, CancellationToken.None));
            });

    [PostgreSqlFact]
    public Task WorkspaceDraftInvalidationCommitsWithDraftAndChecksCurrentRecipientAuthority() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var host = await AdmissionHost.CreateAsync(database, configurationOverrides:
                    new Dictionary<string, string?> { ["AQ:EnableQuestionDraftArchival"] = "true" });
                await host.LoginAsync();
                await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                var membership = await db.WorkspaceMembers.SingleAsync(row =>
                    row.WorkspaceId == host.Workspace.Id && row.UserId == host.Actor.Id);
                membership.Role = WorkspaceRole.Admin;
                void Grant(string capability) => db.Set<CapabilityGrant>().Add(new CapabilityGrant
                {
                    TenantId = host.Tenant.Id,
                    SubjectUserId = host.Actor.Id,
                    GrantedByUserId = host.Actor.Id,
                    CapabilityKey = capability,
                    ScopeType = CapabilityScopeType.Workspace,
                    ScopeId = host.Workspace.Id,
                    GrantedAt = DateTimeOffset.UtcNow.AddMinutes(-1)
                });
                await db.SaveChangesAsync();
                Grant("survey.questions.edit");
                Grant("survey.manage");
                await db.SaveChangesAsync();

                var draft = await WriteAsync(host.Client, HttpMethod.Post, "/api/v1/core/forms",
                    new AqCreateFormRequest(new("workspace", host.Workspace.Id), "survey", "Workspace draft", null),
                    HttpStatusCode.Created);
                var formRoute = $"/api/v1/core/forms/{draft.GetProperty("id").GetGuid():D}";
                var questionsRoute = formRoute + "/question-draft";
                var question = new AqFormField("question", "Original question", "text", false, null, null);
                var original = await WriteAsync(host.Client, HttpMethod.Put, questionsRoute,
                    new AqReplaceQuestionDraftRequest(0, [question]));
                var originalRevision = original.GetProperty("revision").GetInt64();
                var updated = await WriteAsync(host.Client, HttpMethod.Patch, questionsRoute + "/questions",
                    new AqUpdateDraftQuestionRequest(original.GetProperty("questions")[0].GetProperty("versionNo").GetInt64(),
                        question with { Label = "Reviewed question" }));
                var updatedRevision = updated.GetProperty("revision").GetInt64();
                using (var rejected = await SendAsync(host.Client, HttpMethod.Put, questionsRoute,
                    new AqReplaceQuestionDraftRequest(originalRevision, [question])))
                    Assert.Equal(HttpStatusCode.Conflict, rejected.StatusCode);

                var publication = await WriteAsync(host.Client, HttpMethod.Post, formRoute + "/versions",
                    new AqPublishQuestionVersionRequest(draft.GetProperty("versionNo").GetInt64(),
                        "publish", null, null, null, ExpectedDraftRevision: updatedRevision), HttpStatusCode.Created);
                var formId = draft.GetProperty("id").GetGuid();
                var hints = await db.OutboxEvents.AsNoTracking().Where(item => item.AggregateId == formId &&
                    item.EventType == RealtimeEventCatalog.WorkspaceDraftInvalidated).ToArrayAsync();
                Assert.Equal(3, hints.Length);
                Assert.All(hints, item =>
                {
                    var envelope = JsonSerializer.Deserialize<DurableEventEnvelope>(item.PayloadJson, JsonSerializerOptions.Web);
                    Assert.True(RealtimeEventCatalog.IsWorkspaceDraftInvalidation(Assert.IsType<DurableEventEnvelope>(envelope)));
                    var routes = JsonSerializer.Deserialize<RealtimeRoutingTarget[]>(item.RoutingJson, JsonSerializerOptions.Web);
                    Assert.Equal(new RealtimeRoutingTarget(RealtimeSubscriptionType.Workspace, host.Workspace.Id),
                        Assert.Single(Assert.IsType<RealtimeRoutingTarget[]>(routes)));
                });
                await using (var scope = host.Services.CreateAsyncScope())
                {
                    scope.ServiceProvider.GetRequiredService<CurrentTenantService>().SetTenant(host.Tenant.Id, host.Tenant.Slug);
                    var delivery = scope.ServiceProvider.GetRequiredService<AqSurveyManagementService>();
                    Assert.True(await delivery.CanReceiveDraftInvalidationAsync(host.Tenant.Id, host.Actor.Id,
                        host.Workspace.Id, formId, CancellationToken.None));
                    Assert.False(await delivery.CanReceiveDraftInvalidationAsync(host.Tenant.Id, host.Recipient.Id,
                        host.Workspace.Id, formId, CancellationToken.None));
                    Assert.False(await delivery.CanReceiveDraftInvalidationAsync(Guid.NewGuid(), host.Actor.Id,
                        host.Workspace.Id, formId, CancellationToken.None));
                    Assert.False(await delivery.CanReceiveDraftInvalidationAsync(host.Tenant.Id, host.Actor.Id,
                        Guid.NewGuid(), formId, CancellationToken.None));

                    var rollbackId = Guid.NewGuid();
                    var transactionStore = scope.ServiceProvider.GetRequiredService<IAqSurveyManagementStore>();
                    var transactionalOutbox = scope.ServiceProvider.GetRequiredService<ITransactionalOutbox>();
                    var failed = await transactionStore.WriteAsync(async token =>
                    {
                        var savedDraft = await transactionStore.FindAsync<SurveyQuestionDraft>(
                            item => item.FormDefinitionId == formId && item.ArchivedAtUtc == null, token);
                        Assert.IsType<SurveyQuestionDraft>(savedDraft).AdvancePublicationRevision();
                        var hint = new DurableEventEnvelope(rollbackId, RealtimeEventCatalog.WorkspaceDraftInvalidated,
                            1, DateTimeOffset.UtcNow, host.Tenant.Id, "Form", formId, null, RealtimeActor.System(),
                            null, null, JsonSerializer.SerializeToElement(new { }));
                        Assert.True((await transactionalOutbox.EnqueueAsync(hint,
                            [new(RealtimeSubscriptionType.Workspace, host.Workspace.Id)], token)).IsSuccess);
                        await transactionStore.FlushAsync(token);
                        return Result<bool>.Failure("Synthetic failure after both changes were flushed.");
                    }, CancellationToken.None);
                    Assert.False(failed.IsSuccess);
                    Assert.False(await db.OutboxEvents.AnyAsync(row => row.Id == rollbackId));
                    Assert.Equal(updatedRevision + 1, await db.Set<SurveyQuestionDraft>().Where(row =>
                        row.FormDefinitionId == formId && row.ArchivedAtUtc == null).Select(row => row.Revision).SingleAsync());
                }

                await WriteAsync(host.Client, HttpMethod.Put, questionsRoute,
                    new AqReplaceQuestionDraftRequest(updatedRevision + 1, null, Archive: true));
                await WriteAsync(host.Client, HttpMethod.Put, questionsRoute,
                    new AqReplaceQuestionDraftRequest(0, null, RestoreFromVersionId: publication.GetProperty("id").GetGuid()));
                Assert.Equal(5, await db.OutboxEvents.CountAsync(item => item.AggregateId == formId &&
                    item.EventType == RealtimeEventCatalog.WorkspaceDraftInvalidated));
            });
}
