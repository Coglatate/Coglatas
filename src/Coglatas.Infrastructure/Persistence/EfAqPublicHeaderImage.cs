using System.Security.Cryptography;
using System.Text.Json;
using Coglatas.Application.Forms.PublicSurveys;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Infrastructure.Persistence;

public sealed partial class EfAqPublicSurveyStore
{
    public Task<byte[]?> ReadEventSurveyHeaderAsync(string codeDigest, Guid headerId, AqPublicSession? session,
        CancellationToken cancellationToken) =>
        InPublicScopeAsync(codeDigest, PublicEntry.EventSurvey, async (code, token) =>
        {
            var survey = await FindTargetAsync(code, session, lockIdentity: false, token);
            return survey is null ? null
                : await ReadApprovedHeaderBytesAsync(CurrentEventHeaders(code, survey), headerId, code.TenantId, token);
        }, cancellationToken);

    private IQueryable<SurveyPublishedHeader> CurrentEventHeaders(PublicCodeBinding code, AqPublicSurveyTarget survey) =>
        from target in context.Set<SurveyTarget>().AsNoTracking()
        join header in EligibleHeaderSources() on (Guid?)target.Id equals header.SurveyTargetId
        where target.Id == survey.Target.Id && target.FormDefinitionId == header.FormDefinitionId &&
              header.PublishedSurveySchemaId == survey.Schema.Id && target.PublishedSchemaId == survey.Schema.Id &&
              header.WorkspaceId == survey.WorkspaceId && header.FormVersionId == survey.Schema.FormVersionId &&
              context.FormDefinitions.Any(form => form.Id == target.FormDefinitionId && form.DeletedAt == null &&
                  form.Status != FormStatus.Archived) &&
              context.SurveyPublicCodes.Any(entry => entry.Id == code.Id && entry.SurveyTargetId == target.Id &&
                  entry.RevokedAtUtc == null)
        select header;

    private IQueryable<SurveyPublishedHeader> EligibleHeaderSources() =>
        from header in context.Set<SurveyPublishedHeader>().AsNoTracking()
        join file in context.FileObjects.AsNoTracking() on header.SourceFileObjectId equals file.Id
        where header.RevokedAtUtc == null && file.Status == FileObjectStatus.Active && file.DeletedAt == null &&
              file.WorkspaceId == header.WorkspaceId &&
              file.Classification == header.SourceClassification && file.SharingVersion == header.SourceSharingVersion &&
              context.Attachments.Any(attachment => attachment.FileObjectId == file.Id &&
                  attachment.WorkspaceId == header.WorkspaceId && attachment.OwnerType == AttachmentOwnerType.Workspace &&
                  attachment.OwnerId == header.WorkspaceId && attachment.DeletedAt == null &&
                  (attachment.ScanStatus == FileScanStatus.Clean || attachment.ScanStatus == FileScanStatus.Skipped))
        select header;

    private async Task<byte[]?> ReadApprovedHeaderBytesAsync(IQueryable<SurveyPublishedHeader> headers, Guid headerId,
        Guid tenantId, CancellationToken token)
    {
        var candidates = headers.Where(header => header.Id == headerId);
        var approved = await FindAuthorizedHeaderAsync(candidates, tenantId, token);
        if (approved is null)
            return null;

        // Evaluate live publication, source and explicit revocation together again
        // after checking publisher authority and the immutable source version.
        var bytes = await candidates.Select(header => header.Representation).SingleOrDefaultAsync(token);
        return bytes is { Length: > 0 and <= SurveyPublishedHeader.MaximumRepresentationSize } &&
               Convert.ToHexStringLower(SHA256.HashData(bytes)) == approved.RepresentationDigest ? bytes : null;
    }

    private async Task<PublicHeaderAdmission?> FindAuthorizedHeaderAsync(IQueryable<SurveyPublishedHeader> candidates,
        Guid tenantId, CancellationToken token)
    {
        var row = await candidates.Select(header => new PublicHeaderAdmission(header.Id, header.WorkspaceId,
            header.SourceFileObjectId, header.SourceFileVersionId, header.SourceContentSha256, header.RepresentationSha256,
            header.AuthorizedByUserId, header.IsDecorative, header.AlternativeText, header.Placement)).SingleOrDefaultAsync(token);
        if (row is null || !await workspaceAuthorization.CanManageWorkspace(row.Actor, row.WorkspaceId, token))
            return null;

        var version = await files.GetFileVersionAsync(tenantId, row.FileId, row.FileVersionId, token);
        return version is not { SizeBytes: >= 8 and <= SurveyPublishedHeader.MaximumRepresentationSize,
            ContentType: "image/png" or "image/jpeg" } ||
            (version.HashSha256 is { } sourceDigest &&
             !string.Equals(sourceDigest, row.SourceDigest, StringComparison.OrdinalIgnoreCase))
                ? null : row;
    }

    private static AqPublicHeaderImage ToPublicHeader(PublicHeaderAdmission header) =>
        new(header.Id, header.IsDecorative, header.AlternativeText,
            JsonNamingPolicy.CamelCase.ConvertName(header.Placement.ToString()));

    private sealed record PublicHeaderAdmission(Guid Id, Guid WorkspaceId, Guid FileId, Guid FileVersionId,
        string SourceDigest, string RepresentationDigest, Guid Actor, bool IsDecorative, string AlternativeText,
        FormDesignImagePlacement Placement);
}
