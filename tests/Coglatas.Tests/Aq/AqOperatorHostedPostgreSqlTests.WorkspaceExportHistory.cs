using System.Net;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Common.Tenancy;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Tests.PostgreSql;
using Coglatas.Domain.Entities;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Infrastructure.Persistence.SurveyFeedback;
using Microsoft.EntityFrameworkCore;
using AdmissionHost = Coglatas.Tests.PostgreSql.ConversationAdmissionHostedHttpTests.AdmissionHost;

namespace Coglatas.Tests.Aq;

public sealed partial class AqOperatorHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task WorkspaceExportHistoryIsBoundedAndUsesRecordedStatusAndCurrentAuthority() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var host = await AdmissionHost.CreateAsync(database, environmentName: "Test", enableDurableFeedbackExports: true);
                var (form, version) = await SeedWorkspaceExportScopeAsync(database, host);
                await host.LoginAsync();

                var path = $"/api/v1/core/forms/{form.Id:D}/workspace-publication/exports";
                var list = path + $"?versionId={version.Id:D}";
                using (var wrongVersion = await host.Client.GetAsync(path + $"?versionId={Guid.NewGuid():D}"))
                    Assert.Equal(HttpStatusCode.NotFound, wrongVersion.StatusCode);
                Assert.Empty((await GetAsync(host.Client, list)).GetProperty("items").EnumerateArray());

                var selection = new FeedbackCsvRequest("aggregate", ["questionLabel"]);
                await SeedOlderExportsAsync(database, host, form, version);
                var requested = await WriteAsync(host.Client, HttpMethod.Post, list, selection,
                    HttpStatusCode.Accepted, "workspace-history-newest");
                var newest = requested.GetProperty("exportRequestId").GetGuid();
                await WriteAsync(host.Client, HttpMethod.Post, path + $"/{newest:D}/cancel", new { });

                var history = await GetAsync(host.Client, list);
                Assert.True(history.GetProperty("hasOlder").GetBoolean());
                var rows = history.GetProperty("items").EnumerateArray().ToArray();
                Assert.Equal(20, rows.Length);
                Assert.Equal(newest, rows[0].GetProperty("exportRequestId").GetGuid());
                Assert.Equal("aggregate", rows[0].GetProperty("mode").GetString());
                Assert.Equal("cancelled", rows[0].GetProperty("recordedState").GetString());
                Assert.True(rows[0].GetProperty("createdAtUtc").TryGetDateTimeOffset(out _));
                Assert.False(rows[0].TryGetProperty("sourceDigest", out _));

                using var guest = AqPostgreSqlScenario.CreateGuestClient(host);
                guest.DefaultRequestHeaders.Add("X-Tenant-Slug", host.Tenant.Slug);
                using var unauthorized = await guest.GetAsync(list);
                Assert.Equal(HttpStatusCode.Unauthorized, unauthorized.StatusCode);
            });

    private static async Task SeedOlderExportsAsync(string database, AdmissionHost host, FormDefinition form, FormVersion version)
    {
        var tenant = new CurrentTenantService();
        tenant.SetTenant(host.Tenant.Id, host.Tenant.Slug);
        var options = new DbContextOptionsBuilder<AppDbContext>().UseNpgsql(database).Options;
        await using var db = new AppDbContext(options, tenant);
        var publication = await db.Set<WorkspaceSurveyPublication>().SingleAsync(row => row.FormDefinitionId == form.Id);
        var deadline = DateTimeOffset.UtcNow.AddHours(1);
        var requests = Enumerable.Range(0, 20).Select(index => SurveyFeedbackExportRequest.PrepareWorkspaceSurvey(
            Guid.NewGuid(), publication, version, host.Actor.Id, "aggregate", "[\"questionLabel\"]", new string('a', 64),
            $"workspace-history-seed-{index:D2}", deadline)).ToArray();
        db.AddRange(requests.AsEnumerable());
        await db.SaveChangesAsync();
        var store = new EfFeedbackExportExecutionStore(db, new WorkspaceHistoryClock());
        foreach (var request in requests)
        {
            var key = new FeedbackExportExecutionKey(request.TenantId, request.RequesterId, request.Id);
            Assert.NotNull(await store.TryQueueAsync(key, CancellationToken.None));
        }
    }

    private sealed class WorkspaceHistoryClock : IClock
    {
        public DateTimeOffset UtcNow => DateTimeOffset.UtcNow;
    }
}
