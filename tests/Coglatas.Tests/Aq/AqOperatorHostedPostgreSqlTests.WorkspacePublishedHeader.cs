using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text.Json;
using Coglatas.Application.Forms.PublicSurveys;
using Coglatas.Application.Forms.SurveyManagement;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Infrastructure.Files;
using Coglatas.Tests.PostgreSql;
using Coglatas.Web.Configuration;
using Microsoft.EntityFrameworkCore;
using SkiaSharp;
using AdmissionHost = Coglatas.Tests.PostgreSql.ConversationAdmissionHostedHttpTests.AdmissionHost;

namespace Coglatas.Tests.Aq;

public sealed partial class AqOperatorHostedPostgreSqlTests
{
    [PostgreSqlFact]
    public Task WorkspacePublishedHeaderRequiresExplicitCurrentReviewAndCanBeRevoked() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                await using var host = await AdmissionHost.CreateAsync(database, environmentName: "Test",
                    configurationOverrides: new Dictionary<string, string?> { ["AQ:EnablePublicSurveys"] = "true" });
                await host.LoginAsync();
                await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                var member = await db.WorkspaceMembers.SingleAsync(row =>
                    row.WorkspaceId == host.Workspace.Id && row.UserId == host.Actor.Id);
                member.Role = WorkspaceRole.Admin;
                foreach (var capability in new[] { "survey.questions.edit", "survey.manage" })
                {
                    db.Add(new CapabilityGrant
                    {
                        TenantId = host.Tenant.Id, SubjectUserId = host.Actor.Id, GrantedByUserId = host.Actor.Id,
                        CapabilityKey = capability, ScopeType = CapabilityScopeType.Workspace, ScopeId = host.Workspace.Id,
                        GrantedAt = DateTimeOffset.UtcNow.AddMinutes(-1)
                    });
                }
                await db.SaveChangesAsync();

                using var guest = AqPostgreSqlScenario.CreateGuestClient(host);
                guest.DefaultRequestHeaders.Add("X-Tenant-Slug", host.Tenant.Slug);
                var form = await WriteAsync(host.Client, HttpMethod.Post, "/api/v1/core/forms",
                    new AqCreateFormRequest(new("workspace", host.Workspace.Id), "survey", "Published header test", null),
                    HttpStatusCode.Created);
                var formId = form.GetProperty("id").GetGuid();
                var formRoute = $"/api/v1/core/forms/{formId:D}";
                var draftRoute = formRoute + "/question-draft";
                var publicationRoute = formRoute + "/workspace-publication";
                var source = await UploadWorkspaceHeaderAsync(host);
                var selection = new AqDraftHeaderSelection(source.Id, source.Id, false, "Synthetic crest",
                    new AqDraftHeaderCrop(.25m, .25m, .5m, .5m), "end");
                var save = new AqReplaceQuestionDraftRequest(0, [new("comment", "Comment", "text", true, null, null)],
                    Header: new AqDraftHeaderChange(selection, source.Digest));
                var draft = await WriteAsync(host.Client, HttpMethod.Put, draftRoute, save);
                var draftRevision = draft.GetProperty("revision").GetInt64();
                var version = await WriteAsync(host.Client, HttpMethod.Post, formRoute + "/versions",
                    new AqPublishQuestionVersionRequest(1, "publish", null, null, null,
                        ExpectedDraftRevision: draftRevision), HttpStatusCode.Created);
                var versionId = version.GetProperty("id").GetGuid();
                var initial = await WriteAsync(host.Client, HttpMethod.Put, publicationRoute, new AqWorkspaceSurveyPublishRequest(versionId, 0));
                var entry = await WriteAsync(host.Client, HttpMethod.Post, publicationRoute + "/public-code/rotate",
                    new AqChangeCodeRequest(initial.GetProperty("versionNo").GetInt64(), null));
                var initialRevision = entry.GetProperty("versionNo").GetInt64();
                var publicRoute = $"/api/v1/public/surveys/{entry.GetProperty("entryRef").GetString()}";
                Assert.False((await GetAsync(guest, publicRoute)).TryGetProperty("headerImage", out _));
                using (var privateFile = await guest.GetAsync($"/api/files/{source.Id:D}/download"))
                    Assert.Equal(HttpStatusCode.Unauthorized, privateFile.StatusCode);

                var reviewRoute = publicationRoute + $"/header-review?formVersionId={versionId:D}";
                using (var denied = await guest.GetAsync(reviewRoute))
                    Assert.Equal(HttpStatusCode.Unauthorized, denied.StatusCode);
                var staleReview = await GetAsync(host.Client, reviewRoute);
                await WriteAsync(host.Client, HttpMethod.Put, draftRoute, save with
                {
                    ExpectedVersionNo = staleReview.GetProperty("draftRevision").GetInt64(),
                    Header = new AqDraftHeaderChange(selection with { AlternativeText = "Reviewed crest" }, source.Digest)
                });
                using (var stale = await SendAsync(host.Client, HttpMethod.Put, publicationRoute,
                           new AqWorkspaceSurveyPublishRequest(versionId, initialRevision,
                               staleReview.GetProperty("reviewDigest").GetString())))
                    Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);

                var reviewJson = await GetAsync(host.Client, reviewRoute);
                Assert.Equal(["alternativeText", "contentType", "draftRevision", "imageBase64", "isDecorative", "placement", "reviewDigest"],
                    reviewJson.EnumerateObject().Select(property => property.Name).OrderBy(name => name, StringComparer.Ordinal));
                var review = Assert.IsType<AqSurveyHeaderReview>(
                    reviewJson.Deserialize<AqSurveyHeaderReview>(JsonSerializerOptions.Web));
                Assert.Equal(SurveyPublishedHeader.ContentType, review.ContentType);
                Assert.Equal("Reviewed crest", review.AlternativeText);
                Assert.Equal("end", review.Placement);
                Assert.False(review.IsDecorative);
                Assert.True(review.DraftRevision > staleReview.GetProperty("draftRevision").GetInt64());
                var approved = await WriteAsync(host.Client, HttpMethod.Put, publicationRoute,
                    new AqWorkspaceSurveyPublishRequest(versionId, initialRevision, review.ReviewDigest));
                var headerId = approved.GetProperty("headerImageRef").GetGuid();
                var headerRoute = $"/header/{headerId:D}";
                var published = (await GetAsync(guest, publicRoute)).GetProperty("headerImage");
                Assert.Equal(["alternativeText", "id", "isDecorative", "placement"],
                    published.EnumerateObject().Select(property => property.Name).OrderBy(name => name, StringComparer.Ordinal));
                var publishedHeader = Assert.IsType<AqPublicHeaderImage>(
                    published.Deserialize<AqPublicHeaderImage>(JsonSerializerOptions.Web));
                Assert.Equal(headerId, publishedHeader.Id);
                Assert.Equal(review.AlternativeText, publishedHeader.AlternativeText);
                Assert.Equal(review.Placement, publishedHeader.Placement);
                Assert.Equal(review.IsDecorative, publishedHeader.IsDecorative);
                Assert.False(published.TryGetProperty("sourceFileObjectId", out _));
                using (var delivered = await guest.GetAsync(publicRoute + headerRoute))
                {
                    Assert.Equal(HttpStatusCode.OK, delivered.StatusCode);
                    Assert.True(delivered.Headers.CacheControl?.NoStore);
                    Assert.Equal(SurveyPublishedHeader.ContentType, delivered.Content.Headers.ContentType?.MediaType);
                    var bytes = await delivered.Content.ReadAsByteArrayAsync();
                    Assert.Equal(Convert.FromBase64String(review.ImageBase64), bytes);
                    using var bitmap = SKBitmap.Decode(bytes);
                    Assert.Equal((8, 4), (bitmap.Width, bitmap.Height));
                }

                var rotated = await WriteAsync(host.Client, HttpMethod.Post, publicationRoute + "/public-code/rotate",
                    new AqChangeCodeRequest(approved.GetProperty("versionNo").GetInt64(), null));
                using (var old = await guest.GetAsync(publicRoute + headerRoute))
                    Assert.Equal(HttpStatusCode.NotFound, old.StatusCode);
                var activeRoute = $"/api/v1/public/surveys/{rotated.GetProperty("entryRef").GetString()}";
                using (var arbitrary = await guest.GetAsync(activeRoute + $"/header/{source.Id:D}"))
                    Assert.Equal(HttpStatusCode.NotFound, arbitrary.StatusCode);
                var sourceFile = await db.FileObjects.SingleAsync(file => file.Id == source.Id);
                sourceFile.Status = FileObjectStatus.Quarantined;
                await db.SaveChangesAsync();
                using (var quarantined = await guest.GetAsync(activeRoute + headerRoute))
                    Assert.Equal(HttpStatusCode.NotFound, quarantined.StatusCode);
                sourceFile.Status = FileObjectStatus.Active;
                await db.SaveChangesAsync();

                var revisedDraft = await WriteAsync(host.Client, HttpMethod.Put, draftRoute,
                    new AqReplaceQuestionDraftRequest(review.DraftRevision,
                    [
                        new("comment", "Comment", "text", true, null, null),
                        new("follow-up", "Replacement follow-up", "text", false, null, null)
                    ]));
                var next = await WriteAsync(host.Client, HttpMethod.Post, formRoute + "/versions",
                    new AqPublishQuestionVersionRequest(2, "publish", null, null, null,
                        ExpectedDraftRevision: revisedDraft.GetProperty("revision").GetInt64()), HttpStatusCode.Created);
                var nextVersionId = next.GetProperty("id").GetGuid();
                using (var stillPublished = await guest.GetAsync(activeRoute + headerRoute))
                    Assert.Equal(HttpStatusCode.OK, stillPublished.StatusCode);
                var replacement = await WriteAsync(host.Client, HttpMethod.Put, publicationRoute,
                    new AqWorkspaceSurveyPublishRequest(nextVersionId, rotated.GetProperty("versionNo").GetInt64()));
                Assert.False(replacement.TryGetProperty("headerImageRef", out _));
                using (var superseded = await guest.GetAsync(activeRoute + headerRoute))
                    Assert.Equal(HttpStatusCode.NotFound, superseded.StatusCode);
                Assert.False((await GetAsync(guest, activeRoute)).TryGetProperty("headerImage", out _));

                var nextReview = await GetAsync(host.Client, publicationRoute + $"/header-review?formVersionId={nextVersionId:D}");
                var republished = await WriteAsync(host.Client, HttpMethod.Put, publicationRoute,
                    new AqWorkspaceSurveyPublishRequest(nextVersionId, replacement.GetProperty("versionNo").GetInt64(),
                        nextReview.GetProperty("reviewDigest").GetString()));
                var nextHeaderId = republished.GetProperty("headerImageRef").GetGuid();
                Assert.NotEqual(headerId, nextHeaderId);
                var activeImageRoute = activeRoute + $"/header/{nextHeaderId:D}";
                using (var current = await guest.GetAsync(activeImageRoute))
                    Assert.Equal(HttpStatusCode.OK, current.StatusCode);

                var workspace = await db.Workspaces.SingleAsync(row => row.Id == host.Workspace.Id);
                workspace.Status = WorkspaceStatus.Archived;
                await db.SaveChangesAsync();
                using (var archivedWorkspace = await guest.GetAsync(activeImageRoute))
                    Assert.Equal(HttpStatusCode.NotFound, archivedWorkspace.StatusCode);
                workspace.Status = WorkspaceStatus.Active;
                await db.SaveChangesAsync();

                var tenant = await db.Tenants.SingleAsync(row => row.Id == host.Tenant.Id);
                tenant.Status = TenantStatus.Suspended;
                await db.SaveChangesAsync();
                using (var anonymous = AqPostgreSqlScenario.CreateGuestClient(host))
                using (var suspendedTenant = await anonymous.GetAsync(activeImageRoute))
                    Assert.Equal(HttpStatusCode.NotFound, suspendedTenant.StatusCode);
                tenant.Status = TenantStatus.Active;
                await db.SaveChangesAsync();

                using (var discard = await SendAsync(host.Client, HttpMethod.Delete,
                           $"/api/files/{source.Id:D}?reason=Synthetic%20source%20removal", new { }))
                    Assert.True(discard.IsSuccessStatusCode, await discard.Content.ReadAsStringAsync());
                using (var removedSource = await guest.GetAsync(activeImageRoute))
                    Assert.Equal(HttpStatusCode.NotFound, removedSource.StatusCode);

                var revoke = publicationRoute + $"/header?expectedVersionNo={republished.GetProperty("versionNo").GetInt64()}";
                var revoked = await WriteAsync(host.Client, HttpMethod.Delete, revoke, new { });
                Assert.False(revoked.TryGetProperty("headerImageRef", out _));
                Assert.False((await GetAsync(guest, activeRoute)).TryGetProperty("headerImage", out _));
                using (var removed = await guest.GetAsync(activeImageRoute))
                    Assert.Equal(HttpStatusCode.NotFound, removed.StatusCode);
                var historical = await db.Set<SurveyPublishedHeader>().AsNoTracking().SingleAsync(header => header.Id == headerId);
                Assert.NotNull(historical.RevokedAtUtc);
                Assert.Equal(versionId, historical.FormVersionId);
                Assert.Equal(source.Id, historical.SourceFileVersionId);
                Assert.Equal(source.Digest, historical.SourceContentSha256);
                var replacementHistory = await db.Set<SurveyPublishedHeader>().AsNoTracking().SingleAsync(header => header.Id == nextHeaderId);
                Assert.NotNull(replacementHistory.RevokedAtUtc);
                Assert.Equal(nextVersionId, replacementHistory.FormVersionId);
            });

    internal static Task<(Guid Id, string Digest)> UploadWorkspaceHeaderAsync(AdmissionHost host) =>
        UploadWorkspaceHeaderAsync(host.Client, host.Workspace.Id);

    internal static async Task<(Guid Id, string Digest)> UploadWorkspaceHeaderAsync(HttpClient client, Guid workspaceId)
    {
        using var bitmap = new SKBitmap(16, 8);
        bitmap.Erase(SKColors.SteelBlue);
        using var encoded = bitmap.Encode(SKEncodedImageFormat.Png, 100);
        var bytes = encoded.ToArray();
        using var upload = new MultipartFormDataContent();
        upload.Add(new StringContent("Workspace"), "OwnerType");
        upload.Add(new StringContent(workspaceId.ToString("D")), "OwnerId");
        using var content = new ByteArrayContent(bytes);
        content.Headers.ContentType = new MediaTypeHeaderValue("image/png");
        upload.Add(content, "File", "synthetic-header.png");
        using var request = new HttpRequestMessage(HttpMethod.Post, "/api/files");
        request.Content = upload;
        request.Headers.Add(SecurityOptions.CsrfHeaderName, await ReadCsrfAsync(client));
        using var response = await client.SendAsync(request);
        var body = await response.Content.ReadAsStringAsync();
        Assert.True(response.IsSuccessStatusCode, body);
        using var receipt = System.Text.Json.JsonDocument.Parse(body);
        return (receipt.RootElement.GetProperty("fileObjectId").GetGuid(), Convert.ToHexStringLower(SHA256.HashData(bytes)));
    }
}

public sealed class AqPublishedHeaderNormalizerTests
{
    [Fact]
    public void RejectsInvalidMediaAndBuildsAPhysicallyCroppedRepresentation()
    {
        var normalizer = new AqPublishedHeaderNormalizer();
        Assert.Null(normalizer.Normalize(new([137, 80, 78, 71, 13, 10, 26, 10], "image/png"), null));

        using var original = new SKBitmap(16, 8);
        original.Erase(SKColors.Red);
        for (var y = 0; y < original.Height; y++)
            for (var x = 8; x < original.Width; x++)
                original.SetPixel(x, y, SKColors.Blue);
        using var source = original.Encode(SKEncodedImageFormat.Png, 100);
        Assert.Null(normalizer.Normalize(new(source.ToArray(), "image/jpeg"), null));

        var normalized = normalizer.Normalize(new(source.ToArray(), "image/png"), new FormDesignCrop(.5m, 0, .5m, 1));
        Assert.NotNull(normalized);
        using var output = SKBitmap.Decode(normalized);
        Assert.Equal((8, 8), (output.Width, output.Height));
        var pixel = output.GetPixel(0, 0);
        Assert.True(pixel is { Blue: > 220, Red: < 20 });
    }
}
