using System.Net;
using System.Net.Http.Json;
using Coglatas.Application.Forms.SurveyManagement;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Tests.Aq;

public sealed partial class AqPublicSurveyHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task EventPublishedHeaderFollowsTheExactTargetSchemaAndExplicitRevocation() =>
        AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
        {
            var survey = await SeedAsync(database, host, project, activity);
            await host.LoginAsync();
            await AqOperatorHostedPostgreSqlTests.GrantOperatorAsync(database, host, project);
            await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
            var member = await db.WorkspaceMembers.SingleAsync(row =>
                row.WorkspaceId == project.WorkspaceId && row.UserId == host.Actor.Id);
            member.Role = WorkspaceRole.Admin;
            await db.SaveChangesAsync();
            var targetVersion = await db.Set<SurveyTarget>().Where(row => row.Id == survey.TargetId)
                .Select(row => row.VersionNo).SingleAsync();
            var source = await AqOperatorHostedPostgreSqlTests.UploadWorkspaceHeaderAsync(host);
            var targetRoute = $"/api/v1/core/survey-targets/{survey.TargetId:D}";
            var selection = new AqDraftHeaderSelection(source.Id, source.Id, true, null,
                new AqDraftHeaderCrop(.25m, .25m, .5m, .5m), "center");
            using (var draft = new HttpRequestMessage(HttpMethod.Put, targetRoute + "/question-draft")
                   {
                       Content = JsonContent.Create(new AqReplaceQuestionDraftRequest(0, [],
                           Header: new AqDraftHeaderChange(selection, source.Digest)))
                   })
            using (var saved = await SendAsync(host.Client, draft, includeCsrf: true))
                await ReadBranchCommandDataAsync(saved);

            using var guest = AqPostgreSqlScenario.CreateGuestClient(host);
            var publicRoute = SurveyRoute + survey.TargetCode;
            using (var before = await GetDataAsync(guest, publicRoute))
                Assert.False(before.RootElement.GetProperty("data").TryGetProperty("headerImage", out _));
            var reviewRoute = targetRoute + $"/header-review?expectedVersionNo={targetVersion}";
            using (var guestReview = await guest.GetAsync(reviewRoute))
                Assert.Equal(HttpStatusCode.Unauthorized, guestReview.StatusCode);
            using var reviewDocument = await GetDataAsync(host.Client, reviewRoute);
            var review = reviewDocument.RootElement.GetProperty("data");
            var publish = new AqPublishEventHeaderRequest(targetVersion, review.GetProperty("reviewDigest").GetString());
            using var publishRequest = new HttpRequestMessage(HttpMethod.Put, targetRoute + "/header")
                { Content = JsonContent.Create(publish) };
            using var published = await SendAsync(host.Client, publishRequest, includeCsrf: true);
            var publication = await ReadBranchCommandDataAsync(published);
            var headerId = publication.GetProperty("headerImageRef").GetGuid();
            using var read = await GetDataAsync(guest, publicRoute);
            var data = read.RootElement.GetProperty("data");
            Assert.Equal(survey.Digest, data.GetProperty("schemaDigest").GetString());
            var metadata = data.GetProperty("headerImage");
            Assert.Equal(headerId, metadata.GetProperty("id").GetGuid());
            Assert.True(metadata.GetProperty("isDecorative").GetBoolean());
            Assert.Equal(string.Empty, metadata.GetProperty("alternativeText").GetString());
            using (var delivered = await guest.GetAsync(publicRoute + $"/header/{headerId:D}"))
            {
                Assert.Equal(HttpStatusCode.OK, delivered.StatusCode);
                Assert.Equal(SurveyPublishedHeader.ContentType, delivered.Content.Headers.ContentType?.MediaType);
                Assert.Equal(review.GetProperty("imageBase64").GetBytesFromBase64(), await delivered.Content.ReadAsByteArrayAsync());
            }

            using var revoke = new HttpRequestMessage(HttpMethod.Delete,
                targetRoute + $"/header?expectedVersionNo={publication.GetProperty("targetVersionNo").GetInt64()}");
            using var revoked = await SendAsync(host.Client, revoke, includeCsrf: true);
            var revokedData = await ReadBranchCommandDataAsync(revoked);
            Assert.False(revokedData.TryGetProperty("headerImageRef", out _));
            using var denied = await guest.GetAsync(publicRoute + $"/header/{headerId:D}");
            Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
            var savedHeader = await db.Set<SurveyPublishedHeader>().AsNoTracking().SingleAsync(row => row.Id == headerId);
            Assert.Equal(survey.SchemaId, savedHeader.PublishedSurveySchemaId);
            Assert.Equal(survey.TargetId, savedHeader.SurveyTargetId);
            Assert.Null(savedHeader.WorkspaceSurveyPublicationId);
            Assert.NotNull(savedHeader.RevokedAtUtc);
        });
}
