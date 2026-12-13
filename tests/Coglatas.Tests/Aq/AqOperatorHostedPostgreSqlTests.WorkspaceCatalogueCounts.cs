using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;
using AdmissionHost = Coglatas.Tests.PostgreSql.ConversationAdmissionHostedHttpTests.AdmissionHost;

namespace Coglatas.Tests.Aq;

public sealed partial class AqOperatorHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task WorkspaceFormsHomeIncludesSubmittedCountOnlyWhileAuthorized() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var host = await AdmissionHost.CreateAsync(database);
                var (form, _) = await SeedWorkspaceExportScopeAsync(database, host);
                await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                var membership = await db.WorkspaceMembers.SingleAsync(row =>
                    row.WorkspaceId == host.Workspace.Id && row.UserId == host.Actor.Id);
                membership.Role = WorkspaceRole.Admin;
                var publishedForm = await db.Set<FormDefinition>().SingleAsync(row => row.Id == form.Id);
                publishedForm.AdvancePublicationVersion(publishedForm.VersionNo);
                foreach (var capability in new[] { "survey.questions.edit", "survey.manage" })
                {
                    db.Add(new CapabilityGrant
                    {
                        TenantId = host.Tenant.Id, SubjectUserId = host.Actor.Id, GrantedByUserId = host.Actor.Id,
                        CapabilityKey = capability, ScopeType = CapabilityScopeType.Workspace,
                        ScopeId = host.Workspace.Id, GrantedAt = DateTimeOffset.UtcNow
                    });
                }
                await db.SaveChangesAsync();
                await host.LoginAsync();
                var route = $"/api/v1/core/workspaces/{host.Workspace.Id:D}/survey-forms";
                var initial = await GetAsync(host.Client, route);
                var visible = Assert.Single(initial.GetProperty("items").EnumerateArray(),
                    row => row.GetProperty("id").GetGuid() == form.Id);
                Assert.Equal(1, visible.GetProperty("workspaceSubmittedResponseCount").GetInt64());

                var grant = await db.Set<CapabilityGrant>().SingleAsync(row => row.TenantId == host.Tenant.Id &&
                    row.SubjectUserId == host.Actor.Id && row.CapabilityKey == "feedback.read.managed");
                grant.RevokedAt = DateTimeOffset.UtcNow;
                await db.SaveChangesAsync();

                var afterRevocation = await GetAsync(host.Client, route);
                var retained = Assert.Single(afterRevocation.GetProperty("items").EnumerateArray(),
                    row => row.GetProperty("id").GetGuid() == form.Id);
                Assert.False(retained.TryGetProperty("workspaceSubmittedResponseCount", out _));
            });
}

