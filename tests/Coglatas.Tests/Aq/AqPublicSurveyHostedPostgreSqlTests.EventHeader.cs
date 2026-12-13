using System.Net;
using System.Net.Http.Json;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Forms.SurveyManagement;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using AdmissionHost = Coglatas.Tests.PostgreSql.ConversationAdmissionHostedHttpTests.AdmissionHost;

namespace Coglatas.Tests.Aq;

public sealed partial class AqPublicSurveyHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task EventPublishedHeaderFollowsCurrentAuthorityAndRequiresFreshReviewAfterSchemaReplacement()
    {
        var clock = new HeaderReviewClock();
        return AqPostgreSqlScenario.WithHostedEventAsync(async (database, host, project, activity) =>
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
            var draftPath = targetRoute + "/question-draft";
            using var foreign = AqPostgreSqlScenario.CreateGuestClient(host);
            var foreignWorkspaceId = await PrepareForeignImagePublisherAsync(db, host, foreign);
            var foreignSource = await AqOperatorHostedPostgreSqlTests.UploadWorkspaceHeaderAsync(foreign, foreignWorkspaceId);
            var foreignSelection = selection with { FileObjectId = foreignSource.Id, VersionId = foreignSource.Id };
            using (var deniedSource = await SendHeaderCommandAsync(HttpMethod.Put, draftPath,
                       new AqReplaceQuestionDraftRequest(0, [], Header: new AqDraftHeaderChange(foreignSelection, foreignSource.Digest))))
            {
                await AssertErrorAsync(deniedSource, HttpStatusCode.BadRequest, "ValidationFailed");
            }
            using (var wrongDigest = await SendHeaderCommandAsync(HttpMethod.Put, draftPath,
                       new AqReplaceQuestionDraftRequest(0, [], Header: new AqDraftHeaderChange(selection, new string('0', 64)))))
            {
                await AssertErrorAsync(wrongDigest, HttpStatusCode.BadRequest, "ValidationFailed");
            }

            using var saved = await SendHeaderCommandAsync(HttpMethod.Put, draftPath,
                new AqReplaceQuestionDraftRequest(0, [new("follow-up", "Replacement question", "text", false, null, null)],
                    Header: new AqDraftHeaderChange(selection, source.Digest)));
            var draftRevision = (await ReadBranchCommandDataAsync(saved)).GetProperty("revision").GetInt64();

            using var guest = AqPostgreSqlScenario.CreateGuestClient(host);
            var publicRoute = SurveyRoute + survey.TargetCode;
            using (var before = await GetDataAsync(guest, publicRoute))
                Assert.False(before.RootElement.GetProperty("data").TryGetProperty("headerImage", out _));
            var reviewRoute = targetRoute + $"/header-review?expectedVersionNo={targetVersion}";
            using (var guestReview = await guest.GetAsync(reviewRoute))
                Assert.Equal(HttpStatusCode.Unauthorized, guestReview.StatusCode);
            var headerPath = targetRoute + "/header";
            using var earlierReview = await GetDataAsync(host.Client, reviewRoute);
            var expiredToken = earlierReview.RootElement.GetProperty("data").GetProperty("reviewDigest").GetString();
            clock.UtcNow = clock.UtcNow.AddMinutes(16);
            using (var expired = await SendHeaderCommandAsync(HttpMethod.Put, headerPath,
                       new AqPublishEventHeaderRequest(targetVersion, expiredToken)))
                Assert.Equal(HttpStatusCode.Conflict, expired.StatusCode);
            using (var stillPrivate = await GetDataAsync(guest, publicRoute))
                Assert.False(stillPrivate.RootElement.GetProperty("data").TryGetProperty("headerImage", out _));

            using var reviewDocument = await GetDataAsync(host.Client, reviewRoute);
            var review = reviewDocument.RootElement.GetProperty("data");
            var publish = new AqPublishEventHeaderRequest(targetVersion, review.GetProperty("reviewDigest").GetString());
            using (var foreignApproval = await SendHeaderCommandAsync(HttpMethod.Put, headerPath, publish, foreign))
                Assert.Equal(HttpStatusCode.NotFound, foreignApproval.StatusCode);
            using var published = await SendHeaderCommandAsync(HttpMethod.Put, headerPath, publish);
            var publication = await ReadBranchCommandDataAsync(published);
            var headerId = publication.GetProperty("headerImageRef").GetGuid();
            var imageRoute = publicRoute + $"/header/{headerId:D}";
            using var read = await GetDataAsync(guest, publicRoute);
            var data = read.RootElement.GetProperty("data");
            Assert.Equal(survey.Digest, data.GetProperty("schemaDigest").GetString());
            var metadata = data.GetProperty("headerImage");
            Assert.Equal(headerId, metadata.GetProperty("id").GetGuid());
            Assert.True(metadata.GetProperty("isDecorative").GetBoolean());
            Assert.Equal(string.Empty, metadata.GetProperty("alternativeText").GetString());
            using (var delivered = await guest.GetAsync(imageRoute))
            {
                Assert.Equal(HttpStatusCode.OK, delivered.StatusCode);
                Assert.Equal(SurveyPublishedHeader.ContentType, delivered.Content.Headers.ContentType?.MediaType);
                Assert.Equal(review.GetProperty("imageBase64").GetBytesFromBase64(), await delivered.Content.ReadAsByteArrayAsync());
            }

            using (var wrongTenant = await foreign.GetAsync(imageRoute))
                Assert.Equal(HttpStatusCode.NotFound, wrongTenant.StatusCode);
            using var rotation = await SendHeaderCommandAsync(HttpMethod.Post, targetRoute + "/public-code/rotate",
                new AqChangeCodeRequest(publication.GetProperty("targetVersionNo").GetInt64(), null));
            var rotated = await ReadBranchCommandDataAsync(rotation);
            using (var oldCode = await guest.GetAsync(imageRoute))
                Assert.Equal(HttpStatusCode.NotFound, oldCode.StatusCode);
            publicRoute = SurveyRoute + rotated.GetProperty("entryRef").GetString();
            imageRoute = publicRoute + $"/header/{headerId:D}";
            using (var rotatedDelivery = await guest.GetAsync(imageRoute))
            {
                Assert.Equal(HttpStatusCode.OK, rotatedDelivery.StatusCode);
                Assert.Equal(review.GetProperty("imageBase64").GetBytesFromBase64(),
                    await rotatedDelivery.Content.ReadAsByteArrayAsync());
            }

            var previousRevision = rotated.GetProperty("versionNo").GetInt64();
            using var beforeAuthorityLoss = await GetDataAsync(host.Client,
                targetRoute + $"/header-review?expectedVersionNo={previousRevision}");
            var tokenBeforeLoss = beforeAuthorityLoss.RootElement.GetProperty("data").GetProperty("reviewDigest").GetString();
            member.Role = WorkspaceRole.Member;
            await db.SaveChangesAsync();
            using (var missingAuthority = await guest.GetAsync(imageRoute))
                Assert.Equal(HttpStatusCode.NotFound, missingAuthority.StatusCode);
            using (var form = await GetDataAsync(guest, publicRoute))
                Assert.False(form.RootElement.GetProperty("data").TryGetProperty("headerImage", out _));
            using (var unauthorizedRelease = await SendHeaderCommandAsync(HttpMethod.Put, headerPath,
                       new AqPublishEventHeaderRequest(previousRevision, tokenBeforeLoss)))
                Assert.Equal(HttpStatusCode.Conflict, unauthorizedRelease.StatusCode);
            member.Role = WorkspaceRole.Admin;
            await db.SaveChangesAsync();

            using (var replaced = await SendHeaderCommandAsync(HttpMethod.Post, targetRoute + "/question-set-versions",
                       new AqPublishQuestionVersionRequest(previousRevision, "publish", null, null, null,
                           ExpectedDraftRevision: draftRevision)))
                await ReadBranchCommandDataAsync(replaced);
            var replacement = await db.Set<SurveyTarget>().AsNoTracking().Where(row => row.Id == survey.TargetId)
                .Select(row => new { row.VersionNo, row.PublishedSchemaId }).SingleAsync();
            Assert.NotEqual<Guid?>(survey.SchemaId, replacement.PublishedSchemaId);
            using (var obsolete = await guest.GetAsync(imageRoute))
                Assert.Equal(HttpStatusCode.NotFound, obsolete.StatusCode);
            using (var replacedForm = await GetDataAsync(guest, publicRoute))
                Assert.False(replacedForm.RootElement.GetProperty("data").TryGetProperty("headerImage", out _));
            using (var oldReview = await SendHeaderCommandAsync(HttpMethod.Put, headerPath,
                       publish with { ExpectedVersionNo = replacement.VersionNo }))
                Assert.Equal(HttpStatusCode.Conflict, oldReview.StatusCode);

            using var freshReview = await GetDataAsync(host.Client, targetRoute + $"/header-review?expectedVersionNo={replacement.VersionNo}");
            var freshToken = freshReview.RootElement.GetProperty("data").GetProperty("reviewDigest").GetString();
            using var republished = await SendHeaderCommandAsync(HttpMethod.Put, headerPath,
                new AqPublishEventHeaderRequest(replacement.VersionNo, freshToken));
            var updated = await ReadBranchCommandDataAsync(republished);
            var freshHeaderId = updated.GetProperty("headerImageRef").GetGuid();
            Assert.NotEqual(headerId, freshHeaderId);
            var newImageRoute = publicRoute + $"/header/{freshHeaderId:D}";
            using (var freshImage = await guest.GetAsync(newImageRoute))
                Assert.Equal(HttpStatusCode.OK, freshImage.StatusCode);

            using var revoke = new HttpRequestMessage(HttpMethod.Delete,
                headerPath + $"?expectedVersionNo={updated.GetProperty("targetVersionNo").GetInt64()}");
            using var revoked = await SendAsync(host.Client, revoke, includeCsrf: true);
            var revokedData = await ReadBranchCommandDataAsync(revoked);
            Assert.False(revokedData.TryGetProperty("headerImageRef", out _));
            using var denied = await guest.GetAsync(newImageRoute);
            Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
            var savedHeader = await db.Set<SurveyPublishedHeader>().AsNoTracking().SingleAsync(row => row.Id == headerId);
            Assert.Equal(survey.SchemaId, savedHeader.PublishedSurveySchemaId);
            Assert.Equal(survey.TargetId, savedHeader.SurveyTargetId);
            Assert.Null(savedHeader.WorkspaceSurveyPublicationId);
            Assert.NotNull(savedHeader.RevokedAtUtc);
            var replacementHeader = await db.Set<SurveyPublishedHeader>().AsNoTracking().SingleAsync(row => row.Id == freshHeaderId);
            Assert.Equal(replacement.PublishedSchemaId, replacementHeader.PublishedSurveySchemaId);
            Assert.NotNull(replacementHeader.RevokedAtUtc);

            async Task<HttpResponseMessage> SendHeaderCommandAsync<T>(HttpMethod method, string path, T body,
                HttpClient? client = null)
            {
                using var command = new HttpRequestMessage(method, path) { Content = JsonContent.Create(body) };
                return await SendAsync(client ?? host.Client, command, includeCsrf: true);
            }
        }, clock: clock);
    }

    private sealed class HeaderReviewClock : IClock
    {
        public DateTimeOffset UtcNow { get; set; } = DateTimeOffset.UtcNow;
    }

    private static async Task<Guid> PrepareForeignImagePublisherAsync(AppDbContext db,
        AdmissionHost host, HttpClient client)
    {
        using var scope = host.Services.CreateScope();
        var passwords = scope.ServiceProvider.GetRequiredService<IPasswordHasher>();
        var membership = await db.TenantUsers.AsNoTracking().SingleAsync(row => row.UserId == host.ForeignRecipient.Id);
        var tenant = await db.Tenants.AsNoTracking().SingleAsync(row => row.Id == membership.TenantId);
        var actor = await db.Users.SingleAsync(row => row.Id == host.ForeignRecipient.Id);
        actor.PasswordHash = passwords.HashPassword(AdmissionHost.Password);
        var workspace = new Workspace
        {
            TenantId = tenant.Id, Name = "Synthetic foreign image Workspace", Slug = "foreign-survey-header",
            CreatedByUserId = actor.Id, Status = WorkspaceStatus.Active
        };
        db.Add(workspace);
        db.Add(new WorkspaceMember
        {
            TenantId = tenant.Id, WorkspaceId = workspace.Id, UserId = actor.Id,
            Role = WorkspaceRole.Admin, Status = MembershipStatus.Active
        });
        await db.SaveChangesAsync();
        client.DefaultRequestHeaders.Add("X-Tenant-Slug", tenant.Slug);
        using var signedIn = await AdmissionHost.PostAsync(client, "/api/auth/login",
            new { email = actor.Email, password = AdmissionHost.Password });
        Assert.Equal(HttpStatusCode.OK, signedIn.StatusCode);
        return workspace.Id;
    }
}
