using System.Net;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;
using AdmissionHost = Coglatas.Tests.PostgreSql.ConversationAdmissionHostedHttpTests.AdmissionHost;

namespace Coglatas.Tests.Aq;

public sealed partial class AqOperatorHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task WorkspaceCatalogueSortsFilteredFormsAcrossPagesWithStableTies() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var host = await AdmissionHost.CreateAsync(database);
                await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                var membership = await db.WorkspaceMembers.SingleAsync(row =>
                    row.WorkspaceId == host.Workspace.Id && row.UserId == host.Actor.Id);
                membership.Role = WorkspaceRole.Admin;
                db.Set<CapabilityGrant>().Add(new CapabilityGrant
                {
                    TenantId = host.Tenant.Id,
                    SubjectUserId = host.Actor.Id,
                    GrantedByUserId = host.Actor.Id,
                    CapabilityKey = "survey.questions.edit",
                    ScopeType = CapabilityScopeType.Workspace,
                    ScopeId = host.Workspace.Id,
                    GrantedAt = DateTimeOffset.UtcNow.AddMinutes(-1),
                });
                FormDefinition Form(string title, Guid author) =>
                    FormDefinition.Create(host.Tenant.Id, author, host.Workspace.Id, null, null,
                        FormPurpose.Survey, title);
                var zulu = Form("Zulu study", host.Actor.Id);
                var alpha = Form("alpha study", host.Actor.Id);
                var alphaUpper = Form("ALPHA study", host.Actor.Id);
                var excluded = Form("Aardvark study", host.OtherWorkspaceRecipient.Id);
                var nonmatching = Form("Aardvark survey", host.Actor.Id);
                db.AddRange(zulu, alpha, alphaUpper, excluded, nonmatching);
                var latestEdit = new DateTimeOffset(2026, 12, 12, 12, 0, 0, TimeSpan.Zero);
                AuditLog Edit(FormDefinition form, string action, DateTimeOffset time) => new()
                {
                    TenantId = host.Tenant.Id,
                    ActorUserId = host.Actor.Id,
                    EntityType = "AqSurveyManagement",
                    EntityId = form.Id,
                    Action = action,
                    CreatedAt = time,
                };
                db.AddRange(Edit(alpha, "aq.form.metadata.update", latestEdit.AddDays(-1)),
                    Edit(alpha, "aq.form.draft.save", latestEdit),
                    Edit(alphaUpper, "aq.form.draft.restore", latestEdit),
                    Edit(zulu, "aq.form.create", latestEdit.AddDays(1)),
                    Edit(excluded, "aq.form.draft.save", latestEdit.AddDays(1)),
                    Edit(nonmatching, "aq.form.draft.save", latestEdit.AddDays(1)));
                await db.SaveChangesAsync();
                await host.LoginAsync();

                var route = $"/api/v1/core/workspaces/{host.Workspace.Id:D}/survey-forms";
                var query = route + "?search=study&createdByMe=true&state=draft&sort=";
                var tiedOrder = new[] { alpha.Id, alphaUpper.Id }.OrderBy(id => id.ToString("D"), StringComparer.Ordinal).ToArray();
                var first = await GetAsync(host.Client, query + "title-asc&pageSize=1");
                Assert.Equal(tiedOrder[0], Assert.Single(first.GetProperty("items").EnumerateArray()).GetProperty("id").GetGuid());
                var cursor = Uri.EscapeDataString(first.GetProperty("nextCursor").GetString()!);
                var second = await GetAsync(host.Client, query + "title-asc&cursor=" + cursor);
                Assert.Equal([tiedOrder[1], zulu.Id], second.GetProperty("items").EnumerateArray()
                    .Select(item => item.GetProperty("id").GetGuid()));

                var descending = await GetAsync(host.Client, query + "title-desc&pageSize=2");
                Assert.Equal([zulu.Id, tiedOrder[0]], descending.GetProperty("items").EnumerateArray()
                    .Select(item => item.GetProperty("id").GetGuid()));
                var descendingCursor = Uri.EscapeDataString(descending.GetProperty("nextCursor").GetString()!);
                var last = await GetAsync(host.Client, query + "title-desc&cursor=" + descendingCursor);
                Assert.Equal(tiedOrder[1], Assert.Single(last.GetProperty("items").EnumerateArray()).GetProperty("id").GetGuid());

                var recentlyEdited = await GetAsync(host.Client, query + "recently-edited&pageSize=1");
                var editedRow = Assert.Single(recentlyEdited.GetProperty("items").EnumerateArray());
                Assert.Equal(tiedOrder[0], editedRow.GetProperty("id").GetGuid());
                Assert.Equal(latestEdit, editedRow.GetProperty("lastEditedAtUtc").GetDateTimeOffset());
                Assert.NotEqual(editedRow.GetProperty("createdAtUtc").GetDateTimeOffset(), latestEdit);
                var editCursor = Uri.EscapeDataString(recentlyEdited.GetProperty("nextCursor").GetString()!);
                var subsequentEdits = await GetAsync(host.Client, query + "recently-edited&cursor=" + editCursor);
                var editRows = subsequentEdits.GetProperty("items").EnumerateArray().ToArray();
                Assert.Equal([tiedOrder[1], zulu.Id], editRows.Select(item => item.GetProperty("id").GetGuid()));
                Assert.Equal(latestEdit, editRows[0].GetProperty("lastEditedAtUtc").GetDateTimeOffset());
                Assert.False(editRows[1].TryGetProperty("lastEditedAtUtc", out _));

                foreach (var invalid in new[]
                {
                    query + "unsupported",
                    query + "title-desc&cursor=" + cursor,
                    query + "recently-edited&cursor=" + cursor,
                    route + "?search=study&sort=title-asc&cursor=" + cursor,
                })
                {
                    using var rejected = await host.Client.GetAsync(invalid);
                    Assert.Equal(HttpStatusCode.BadRequest, rejected.StatusCode);
                }
            });
}
