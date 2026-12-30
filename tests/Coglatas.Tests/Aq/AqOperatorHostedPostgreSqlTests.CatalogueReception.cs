using System.Net;
using Coglatas.Application.Forms.SurveyManagement;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;
using AdmissionHost = Coglatas.Tests.PostgreSql.ConversationAdmissionHostedHttpTests.AdmissionHost;

namespace Coglatas.Tests.Aq;

public sealed partial class AqOperatorHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task WorkspaceCatalogueFiltersCurrentReceptionBeforePagination() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var host = await AdmissionHost.CreateAsync(database,
                    configurationOverrides: new Dictionary<string, string?> { ["AQ:EnablePublicSurveys"] = "true" });
                await host.LoginAsync();
                await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                var membership = await db.WorkspaceMembers.SingleAsync(row =>
                    row.WorkspaceId == host.Workspace.Id && row.UserId == host.Actor.Id);
                membership.Role = WorkspaceRole.Admin;
                var manager = new CapabilityGrant
                {
                    TenantId = host.Tenant.Id, SubjectUserId = host.Actor.Id, GrantedByUserId = host.Actor.Id,
                    CapabilityKey = "survey.manage", ScopeType = CapabilityScopeType.Workspace,
                    ScopeId = host.Workspace.Id, GrantedAt = DateTimeOffset.UtcNow.AddMinutes(-1)
                };
                db.AddRange(manager, new CapabilityGrant
                {
                    TenantId = host.Tenant.Id, SubjectUserId = host.Actor.Id, GrantedByUserId = host.Actor.Id,
                    CapabilityKey = "survey.questions.edit", ScopeType = CapabilityScopeType.Workspace,
                    ScopeId = host.Workspace.Id, GrantedAt = DateTimeOffset.UtcNow.AddMinutes(-1)
                });
                await db.SaveChangesAsync();

                var catalogue = $"/api/v1/core/workspaces/{host.Workspace.Id:D}/survey-forms";
                var linkPending = await CreateSurveyAsync(host.Client, host.Workspace.Id, "A without a link", issueCode: false);
                var firstOpen = await CreateSurveyAsync(host.Client, host.Workspace.Id, "B open", issueCode: true);
                var secondOpen = await CreateSurveyAsync(host.Client, host.Workspace.Id, "C open", issueCode: true);
                using (var invalid = await host.Client.GetAsync(catalogue + "?reception=unknown"))
                    Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);

                await AssertOnlyAsync(host.Client, "awaitingLink", linkPending.Id);
                var firstPage = await GetAsync(host.Client, catalogue + "?reception=open&sort=title-asc&pageSize=1");
                Assert.Equal(firstOpen.Id, Assert.Single(firstPage.GetProperty("items").EnumerateArray()).GetProperty("id").GetGuid());
                var cursor = Uri.EscapeDataString(firstPage.GetProperty("nextCursor").GetString()!);
                var secondPage = await GetAsync(host.Client, catalogue + "?reception=open&sort=title-asc&pageSize=1&cursor=" + cursor);
                Assert.Equal(secondOpen.Id, Assert.Single(secondPage.GetProperty("items").EnumerateArray()).GetProperty("id").GetGuid());
                using (var differentFilter = await host.Client.GetAsync(catalogue + "?reception=awaitingLink&sort=title-asc&cursor=" + cursor))
                    Assert.Equal(HttpStatusCode.BadRequest, differentFilter.StatusCode);

                var now = DateTimeOffset.UtcNow;
                var revision = firstOpen.Revision;
                await SetWindowAsync(host.Client, new(now.AddDays(1), now.AddDays(2)));
                await AssertOnlyAsync(host.Client, "notStarted", firstOpen.Id);
                await SetWindowAsync(host.Client, new(now.AddDays(-2), now.AddDays(-1)));
                await AssertOnlyAsync(host.Client, "windowExpired", firstOpen.Id);
                await WriteAsync(host.Client, HttpMethod.Patch, firstOpen.Path + "/reception",
                    new AqWorkspaceSurveyReceptionRequest(false, revision));
                await AssertOnlyAsync(host.Client, "manualStop", firstOpen.Id);
                await AssertOnlyAsync(host.Client, "open", secondOpen.Id);

                manager.RevokedAt = DateTimeOffset.UtcNow;
                await db.SaveChangesAsync();
                using var denied = await host.Client.GetAsync(catalogue + "?reception=open");
                Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
                var editable = await GetAsync(host.Client, catalogue);
                Assert.Equal(3, editable.GetProperty("items").GetArrayLength());
                Assert.All(editable.GetProperty("items").EnumerateArray(), item =>
                    Assert.False(item.TryGetProperty("workspacePublicationState", out _)));

                async Task SetWindowAsync(HttpClient client, AqWorkspaceSurveyReceptionWindow window)
                {
                    var result = await WriteAsync(client, HttpMethod.Patch, firstOpen.Path + "/reception",
                        new AqWorkspaceSurveyReceptionRequest(null, revision, window));
                    revision = result.GetProperty("versionNo").GetInt64();
                }

                async Task AssertOnlyAsync(HttpClient client, string state, Guid id)
                {
                    var filtered = await GetAsync(client, catalogue + "?reception=" + state);
                    var item = Assert.Single(filtered.GetProperty("items").EnumerateArray());
                    Assert.Equal(id, item.GetProperty("id").GetGuid());
                    Assert.Equal(state, item.GetProperty("workspacePublicationState").GetString());
                }

                async Task<(Guid Id, string Path, long Revision)> CreateSurveyAsync(HttpClient client, Guid workspaceId, string title, bool issueCode)
                {
                    const string forms = "/api/v1/core/forms";
                    var created = await WriteAsync(client, HttpMethod.Post, forms,
                        new AqCreateFormRequest(new("workspace", workspaceId), "survey", title, null), HttpStatusCode.Created);
                    var id = created.GetProperty("id").GetGuid();
                    var formPath = $"{forms}/{id:D}";
                    var version = await WriteAsync(client, HttpMethod.Post, formPath + "/versions",
                        new AqPublishQuestionVersionRequest(1, "publish", [new("feedback", "Feedback", "text", true, null, null)],
                            null, null), HttpStatusCode.Created);
                    var path = formPath + "/workspace-publication";
                    var publication = await WriteAsync(client, HttpMethod.Put, path,
                        new AqWorkspaceSurveyPublishRequest(version.GetProperty("id").GetGuid(), 0));
                    var current = publication.GetProperty("versionNo").GetInt64();
                    if (issueCode)
                    {
                        var rotated = await WriteAsync(client, HttpMethod.Post, path + "/public-code/rotate", new AqChangeCodeRequest(current, null));
                        current = rotated.GetProperty("versionNo").GetInt64();
                    }

                    return (id, path, current);
                }
            });
}
