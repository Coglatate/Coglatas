using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;
using Coglatas.Application.Common;
using Coglatas.Application.Forms.PublicSurveys;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;

namespace Coglatas.Application.Forms.SurveyManagement;

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record AqPublishEventHeaderRequest(long ExpectedVersionNo, string? HeaderReviewDigest);

public sealed record AqEventHeaderPublication(long TargetVersionNo,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] Guid? HeaderImageRef);

public sealed partial class AqSurveyManagementService
{
    public async Task<Result<AqSurveyHeaderReview>> ReviewEventHeaderAsync(
        Guid targetId, long expectedVersionNo, CancellationToken token)
    {
        var scope = await RequireEventHeaderScopeAsync(targetId, expectedVersionNo, token);
        if (!scope.IsSuccess)
            return Failure<AqSurveyHeaderReview>(scope.ErrorDetail!);
        var prepared = await PrepareEventHeaderAsync(scope.Value!, token);
        return prepared is null ? NotFound<AqSurveyHeaderReview>() : Success(ToHeaderReview(prepared));
    }

    public Task<Result<AqEventHeaderPublication>> PublishEventHeaderAsync(
        Guid targetId, AqPublishEventHeaderRequest request, CancellationToken cancellationToken) =>
        store.WriteAsync(async token =>
        {
            var result = await RequireEventHeaderScopeAsync(targetId, request.ExpectedVersionNo, token);
            if (!result.IsSuccess)
                return Failure<AqEventHeaderPublication>(result.ErrorDetail!);
            var scope = result.Value!;
            if (request.HeaderReviewDigest is not { } review || headerReviews.Unprotect(review, clock.UtcNow) is not { } digest ||
                await PrepareEventHeaderAsync(scope, token) is not { } prepared || prepared.ReviewDigest != digest)
                return Conflict<AqEventHeaderPublication>("Review the current Event header representation before publishing it.");

            if (await FindActiveEventHeaderAsync(targetId, token) is { } previous)
            {
                previous.Revoke(clock.UtcNow);
                await store.FlushAsync(token);
            }

            scope.Target.AdvancePublicEntryVersion(request.ExpectedVersionNo);
            var header = SurveyPublishedHeader.Approve(scope.Target, scope.Publication, scope.Workspace, prepared.Asset,
                prepared.SourceVersionId, prepared.SourceSharingVersion, prepared.SourceClassification, prepared.Content,
                scope.Actor, clock.UtcNow);
            store.Add(header);
            await AuditAsync(scope.Actor, "aq.target.header.approve", targetId, token, new Dictionary<string, object?>
            {
                ["headerRef"] = header.Id, ["publishedSchemaId"] = scope.Publication.Id,
                ["publicationRevision"] = scope.Target.VersionNo, ["representationDigest"] = header.RepresentationSha256
            });
            return Success(new AqEventHeaderPublication(scope.Target.VersionNo, header.Id));
        }, cancellationToken);

    public Task<Result<AqEventHeaderPublication>> RevokeEventHeaderAsync(
        Guid targetId, long expectedVersionNo, CancellationToken cancellationToken) =>
        store.WriteAsync(async token =>
        {
            var result = await RequireEventHeaderScopeAsync(targetId, expectedVersionNo, token);
            if (!result.IsSuccess)
                return Failure<AqEventHeaderPublication>(result.ErrorDetail!);
            var scope = result.Value!;
            var header = await FindActiveEventHeaderAsync(targetId, token);
            if (header is null)
                return NotFound<AqEventHeaderPublication>();

            header.Revoke(clock.UtcNow);
            scope.Target.AdvancePublicEntryVersion(expectedVersionNo);
            await AuditAsync(scope.Actor, "aq.target.header.revoke", targetId, token,
                new Dictionary<string, object?> { ["headerRef"] = header.Id, ["publicationRevision"] = scope.Target.VersionNo });
            return Success(new AqEventHeaderPublication(scope.Target.VersionNo, null));
        }, cancellationToken);

    private async Task<Result<EventHeaderScope>> RequireEventHeaderScopeAsync(
        Guid targetId, long expectedVersionNo, CancellationToken token)
    {
        var targetScope = await RequireTargetAsync(targetId, Manage, token);
        if (!targetScope.IsSuccess)
            return Failure<EventHeaderScope>(targetScope.ErrorDetail!);
        var (scope, target) = targetScope.Value;
        if (currentUser.SessionId is not { } sessionId || !(await sessions.ValidateSessionAsync(scope.Actor, sessionId,
                target.TenantId, requireActiveTenantMembership: true, cancellationToken: token)).IsValid)
            return Failure<EventHeaderScope>(new("AuthenticationRequired", "Sign in to continue."));
        var versionError = CheckVersion<EventHeaderScope>(target.VersionNo, expectedVersionNo);
        if (versionError is not null)
            return versionError;
        var authority = await RequireFormAsync(target.FormDefinitionId, token);
        if (!authority.IsSuccess)
            return Failure<EventHeaderScope>(authority.ErrorDetail!);
        var workspace = await store.FindAsync<Workspace>(row => row.Id == scope.Project.WorkspaceId &&
            row.Status == WorkspaceStatus.Active && row.DeletedAt == null, token);
        var publication = await CurrentPublicationAsync(target, token);
        if (authority.Value!.Status == FormStatus.Archived || workspace is null || publication is null ||
            !await store.AnyAsync<Presentation>(row => row.Id == target.PresentationId &&
                row.EventId == target.EventId && row.ProjectId == scope.Project.Id, token) ||
            !await store.AnyAsync<SurveyCampaign>(row => row.Id == target.CampaignId && row.EventId == target.EventId &&
                row.FormDefinitionId == target.FormDefinitionId, token))
            return NotFound<EventHeaderScope>();

        return Success(new EventHeaderScope(scope.Actor, target, publication, workspace));
    }

    private async Task<PreparedHeader?> PrepareEventHeaderAsync(EventHeaderScope scope, CancellationToken token)
    {
        var draft = await FindDraftAsync(scope.Target.Id, true, token);
        if (draft?.ReadHeader() is not { } selected ||
            await PrepareHeaderSourceAsync(scope.Workspace, scope.Actor, selected, token) is not { } source)
            return null;
        var digest = AqPublicSurveyService.Hash(JsonSerializer.Serialize(new
        {
            scope.Workspace.TenantId,
            WorkspaceId = scope.Workspace.Id,
            scope.Target.EventId,
            scope.Target.PresentationId,
            TargetId = scope.Target.Id,
            scope.Target.FormDefinitionId,
            PublishedSchemaId = scope.Publication.Id,
            scope.Publication.SchemaDigest,
            PublicationRevision = scope.Target.VersionNo,
            ActorId = scope.Actor,
            DraftRevision = draft.Revision,
            FileVersionId = selected.VersionId,
            source.SharingVersion,
            source.Classification,
            Asset = selected.Asset,
            RepresentationDigest = Convert.ToHexStringLower(SHA256.HashData(source.Content))
        }));
        return new PreparedHeader(selected.Asset, selected.VersionId, source.SharingVersion, source.Classification,
            draft.Revision, source.Content, digest);
    }

    private Task<SurveyPublishedHeader?> FindActiveEventHeaderAsync(Guid targetId, CancellationToken token) =>
        store.FindAsync<SurveyPublishedHeader>(header => header.SurveyTargetId == targetId && header.RevokedAtUtc == null, token);

    private sealed record EventHeaderScope(Guid Actor, SurveyTarget Target, PublishedSurveySchema Publication, Workspace Workspace);
}
