using System.Security.Cryptography;
using System.Text.Json;
using Coglatas.Application.Common;
using Coglatas.Application.Forms.PublicSurveys;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;

namespace Coglatas.Application.Forms.SurveyManagement;

public sealed record AqSurveyHeaderReview(string ReviewDigest, string ImageBase64, string ContentType,
    bool IsDecorative, string AlternativeText, string Placement, long DraftRevision);

public interface IAqHeaderReviewCodec
{
    string Protect(string reviewDigest, DateTimeOffset expiresUtc);
    string? Unprotect(string protectedReview, DateTimeOffset now);
}

public sealed partial class AqSurveyManagementService
{
    private static readonly TimeSpan HeaderReviewLifetime = TimeSpan.FromMinutes(15);

    public async Task<Result<AqSurveyHeaderReview>> ReviewWorkspaceHeaderAsync(
        Guid formId, Guid formVersionId, CancellationToken token)
    {
        var authority = await RequireWorkspacePublicationAuthorityAsync(formId, token);
        if (!authority.IsSuccess)
            return Failure<AqSurveyHeaderReview>(authority.ErrorDetail!);

        var (workspace, form) = authority.Value;
        var version = await store.FindAsync<FormVersion>(item => item.Id == formVersionId &&
            item.FormDefinitionId == formId, token);
        if (version is null)
            return NotFound<AqSurveyHeaderReview>();

        var publication = await FindWorkspacePublicationAsync(formId, token);
        var prepared = await PrepareWorkspaceHeaderAsync(workspace, form, version, publication, token);
        if (prepared is null)
            return NotFound<AqSurveyHeaderReview>();

        return Success(ToHeaderReview(prepared));
    }

    public Task<Result<AqWorkspaceSurveyPublication>> RevokeWorkspaceHeaderAsync(
        Guid formId, long expectedVersionNo, CancellationToken cancellationToken) =>
        store.WriteAsync(async token =>
        {
            var authority = await RequireWorkspacePublicationAuthorityAsync(formId, token);
            if (!authority.IsSuccess)
                return Failure<AqWorkspaceSurveyPublication>(authority.ErrorDetail!);
            var publication = await FindWorkspacePublicationAsync(formId, token);
            if (publication is null)
                return NotFound<AqWorkspaceSurveyPublication>();
            var stale = CheckVersion<AqWorkspaceSurveyPublication>(publication.VersionNo, expectedVersionNo);
            if (stale is not null)
                return stale;
            var current = await FindWorkspaceHeaderAsync(publication.Id, token);
            if (current is null)
                return NotFound<AqWorkspaceSurveyPublication>();

            current.Revoke(clock.UtcNow);
            publication.AdvancePublicEntryVersion(expectedVersionNo);
            await AuditAsync(currentUser.UserId!.Value, "aq.workspace.header.revoke", formId, token,
                new Dictionary<string, object?> { ["headerRef"] = current.Id, ["publicationRevision"] = publication.VersionNo });
            return Success(await ToWorkspacePublicationAsync(publication, token, readHeader: false));
        }, cancellationToken);

    private async Task<PreparedHeader?> PrepareWorkspaceHeaderAsync(Workspace workspace, FormDefinition form,
        FormVersion version, WorkspaceSurveyPublication? publication, CancellationToken token)
    {
        var actor = currentUser.UserId!.Value;
        var draft = await FindDraftAsync(form.Id, false, token);
        if (draft?.ReadHeader() is not { } selected ||
            await PrepareHeaderSourceAsync(workspace, actor, selected, token) is not { } source)
            return null;
        var digest = AqPublicSurveyService.Hash(JsonSerializer.Serialize(new
        {
            workspace.TenantId,
            WorkspaceId = workspace.Id,
            FormId = form.Id,
            VersionId = version.Id,
            PublicationId = publication?.Id,
            PublicationRevision = publication?.VersionNo ?? 0,
            ActorId = actor,
            DraftRevision = draft.Revision,
            FileVersionId = selected.VersionId,
            SharingVersion = source.SharingVersion,
            classification = source.Classification,
            Asset = selected.Asset,
            RepresentationDigest = Convert.ToHexStringLower(SHA256.HashData(source.Content))
        }));
        return new PreparedHeader(selected.Asset, selected.VersionId, source.SharingVersion, source.Classification,
            draft.Revision, source.Content, digest);
    }

    private async Task<PreparedHeaderSource?> PrepareHeaderSourceAsync(Workspace workspace, Guid actor,
        SurveyQuestionDraft.SurveyDraftHeader selected, CancellationToken token)
    {
        // The Files sharing service uses current Workspace management authority
        // to change who can read direct Workspace attachments.
        if (!await workspaces.CanManageWorkspace(actor, workspace.Id, token))
            return null;

        var asset = selected.Asset;
        var source = await fileActivity.ReadWorkspaceImageCandidateAsync(workspace.Id, asset.FileObjectId,
            selected.VersionId, token);
        if (!source.IsSuccess || !string.Equals(Convert.ToHexStringLower(SHA256.HashData(source.Value!.Content)),
                asset.ContentSha256, StringComparison.Ordinal))
            return null;

        var file = await store.FindAsync<FileObject>(item => item.Id == asset.FileObjectId &&
            item.WorkspaceId == workspace.Id && item.DeletedAt == null && item.Status == FileObjectStatus.Active, token);
        if (file?.Classification is not { } classification ||
            classification is DataClassification.UnknownSensitive or DataClassification.StudentRecordRestricted)
            return null;
        var normalized = headerNormalizer.Normalize(source.Value, asset.Crop);
        return normalized is null ? null : new PreparedHeaderSource(file.SharingVersion, classification, normalized);
    }

    private AqSurveyHeaderReview ToHeaderReview(PreparedHeader header) =>
        new(headerReviews.Protect(header.ReviewDigest, clock.UtcNow.Add(HeaderReviewLifetime)),
            Convert.ToBase64String(header.Content), SurveyPublishedHeader.ContentType, header.Asset.IsDecorative,
            header.Asset.AlternativeText, Wire(header.Asset.Placement), header.DraftRevision);

    private Task<SurveyPublishedHeader?> FindWorkspaceHeaderAsync(Guid publicationId, CancellationToken token) =>
        store.FindAsync<SurveyPublishedHeader>(header => header.WorkspaceSurveyPublicationId == publicationId &&
            header.RevokedAtUtc == null, token);

    private sealed record PreparedHeader(FormDesignAsset Asset, Guid SourceVersionId,
        long SourceSharingVersion, DataClassification SourceClassification, long DraftRevision, byte[] Content,
        string ReviewDigest);
    private sealed record PreparedHeaderSource(long SharingVersion, DataClassification Classification, byte[] Content);
}
