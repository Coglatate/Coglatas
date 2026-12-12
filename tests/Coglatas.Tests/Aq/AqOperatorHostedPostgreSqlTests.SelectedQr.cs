using System.Net;
using System.Text.Json;
using Coglatas.Application.Forms.SurveyManagement;
using Coglatas.Domain.Entities;
using Coglatas.Tests.PostgreSql;
using Coglatas.Web.Models;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Tests.Aq;

public sealed partial class AqOperatorHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task OperatorPrintsAnExactSelectedQrBatchWithoutAuditingFailedSelections() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            const string core = "/api/v1/core";
            var eventRoute = $"{core}/events/{activity.Id:D}";
            await GrantOperatorAsync(database, host, project);
            await host.LoginAsync();
            await WriteAsync(host.Client, HttpMethod.Patch, eventRoute + "/feedback-settings", new
            {
                expectedVersionNo = 1L,
                startAt = activity.StartsAt,
                endAt = activity.EndsAt,
                timeZone = "UTC",
                nameMode = "anonymous"
            });
            var form = await WriteAsync(host.Client, HttpMethod.Post, core + "/forms", new
            {
                owner = new AqFormOwnerRequest("project", project.Id),
                purpose = "survey",
                title = "Synthetic selected QR form"
            }, HttpStatusCode.Created);
            var formId = form.GetProperty("id").GetGuid();
            var common = await WriteAsync(host.Client, HttpMethod.Post, $"{core}/forms/{formId:D}/versions", new
            {
                expectedVersionNo = form.GetProperty("versionNo").GetInt64(),
                action = "publish",
                fields = new[] { new { fieldKey = "rating", label = "Rating", type = "number", required = true } }
            }, HttpStatusCode.Created);
            var commonVersionId = common.GetProperty("id").GetGuid();

            async Task<string> CreateCampaignAsync()
            {
                var campaign = await WriteAsync(host.Client, HttpMethod.Post, eventRoute + "/survey-campaigns",
                    new { formDefinitionId = formId, policyRef = activity.Id }, HttpStatusCode.Created);
                var route = $"{core}/survey-campaigns/{campaign.GetProperty("id").GetGuid():D}";
                await WriteAsync(host.Client, HttpMethod.Patch, route, new
                {
                    expectedVersionNo = campaign.GetProperty("versionNo").GetInt64(),
                    enabled = true,
                    published = true
                });
                return route;
            }

            async Task<(Guid Id, long Version, string Title, string Url)> CreateTargetAsync(string route, string title)
            {
                var presentation = await CreatePresentationAsync(host.Client, eventRoute, activity, title);
                var target = await WriteAsync(host.Client, HttpMethod.Post, route + "/targets", new
                {
                    presentationId = presentation.GetProperty("presentation").GetProperty("id").GetGuid(),
                    commonVersionId,
                    settings = new { enabled = true, resultsStopped = false }
                }, HttpStatusCode.Created);
                var url = new Uri(host.Client.BaseAddress!, "/app/aq/surveys/" + target.GetProperty("surveyEntryRef").GetString());
                return (target.GetProperty("id").GetGuid(), target.GetProperty("versionNo").GetInt64(), title, url.AbsoluteUri);
            }

            var campaignRoute = await CreateCampaignAsync();
            var first = await CreateTargetAsync(campaignRoute, "A selected presentation");
            var omitted = await CreateTargetAsync(campaignRoute, "B unselected presentation");
            var second = await CreateTargetAsync(campaignRoute, "C selected presentation");
            var foreign = await CreateTargetAsync(await CreateCampaignAsync(), "Different campaign presentation");
            var selectedRoute = campaignRoute + "/qr-export/selected";
            var selection = $"{selectedRoute}?targetIds={second.Id:D}&targetIds={first.Id:D}&layout=poster";
            using var guest = AqPostgreSqlScenario.CreateGuestClient(host);
            using (var unauthorized = await guest.GetAsync(selection))
                Assert.Equal(HttpStatusCode.Unauthorized, unauthorized.StatusCode);

            using var response = await host.Client.GetAsync(selection);
            if (!response.IsSuccessStatusCode)
                Assert.Fail($"Expected the selected PDF, received {(int)response.StatusCode}: {await response.Content.ReadAsStringAsync()}");
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            Assert.True(response.Headers.CacheControl?.NoStore is true);
            Assert.Equal("application/pdf", response.Content.Headers.ContentType?.MediaType);
            Assert.Equal("survey-qr.pdf", response.Content.Headers.ContentDisposition?.FileNameStar);
            var pdf = await response.Content.ReadAsByteArrayAsync();
            Assert.Equal(AqQrDocuments.Pdf([(first.Title, first.Url), (second.Title, second.Url)], AqQrPrintLayout.Poster), pdf);

            foreach (var invalidRoute in new[]
            {
                selectedRoute,
                selectedRoute + "?targetIds=",
                selectedRoute + "?targetIds=invalid",
                selectedRoute + $"?targetIds={Guid.Empty:D}",
                selectedRoute + $"?targetIds={first.Id:D}&targetIds={first.Id:D}",
                selection.Replace("layout=poster", "layout=unknown", StringComparison.Ordinal)
            })
            {
                using var invalid = await host.Client.GetAsync(invalidRoute);
                Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
            }

            using (var tooLarge = await host.Client.GetAsync(selectedRoute + "?" +
                string.Join('&', Enumerable.Range(0, 101).Select(_ => $"targetIds={Guid.NewGuid():D}"))))
                Assert.Equal(HttpStatusCode.RequestEntityTooLarge, tooLarge.StatusCode);

            await WriteAsync(host.Client, HttpMethod.Post, $"{core}/survey-targets/{second.Id:D}/public-code/revoke",
                new { expectedVersionNo = second.Version });
            foreach (var unavailableId in new[] { second.Id, foreign.Id, Guid.NewGuid() })
            {
                using var unavailable = await host.Client.GetAsync($"{selectedRoute}?targetIds={first.Id:D}&targetIds={unavailableId:D}");
                Assert.Equal(HttpStatusCode.NotFound, unavailable.StatusCode);
                Assert.Equal("application/json", unavailable.Content.Headers.ContentType?.MediaType);
            }

            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var generation = Assert.Single(await db.AuditLogs.Where(row =>
                row.TenantId == host.Tenant.Id && row.Action == "aq.distribution.qr.generate").ToListAsync());
            Assert.Equal(nameof(SurveyCampaign), generation.EntityType);
            Assert.Equal(host.Actor.Id, generation.ActorUserId);
            using var metadata = JsonDocument.Parse(generation.MetadataJson!);
            Assert.Equal("pdf", metadata.RootElement.GetProperty("format").GetString());
            Assert.Equal("generated", metadata.RootElement.GetProperty("outcome").GetString());
            var references = metadata.RootElement.GetProperty("codeGenerationRefs").EnumerateArray()
                .Select(entry => entry.GetGuid()).ToArray();
            var expected = await db.Set<SurveyPublicCode>().Where(row =>
                row.SurveyTargetId == first.Id || row.SurveyTargetId == second.Id).Select(row => row.Id).ToArrayAsync();
            Assert.Equal(expected.Order(), references.Order());
            Assert.DoesNotContain(omitted.Url, generation.MetadataJson, StringComparison.Ordinal);
        });
}
