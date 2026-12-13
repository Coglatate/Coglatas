using System.Security.Cryptography;
using Coglatas.Domain.Common;
using Coglatas.Domain.Enums;

namespace Coglatas.Domain.Entities;

public sealed class SurveyPublishedHeader : AuditableEntity, ITenantEntity
{
    public const int MaximumRepresentationSize = 2 * 1024 * 1024;
    public const string ContentType = "image/webp";

    private SurveyPublishedHeader() { }

    public Guid TenantId { get; private init; }
    Guid ITenantEntity.TenantId
    {
        get => TenantId;
        set
        {
            if (value != TenantId)
                throw new InvalidOperationException("Tenant identity is immutable.");
        }
    }

    public Guid? WorkspaceSurveyPublicationId { get; private init; }
    public Guid? SurveyTargetId { get; private init; }
    public Guid? PublishedSurveySchemaId { get; private init; }
    public Guid FormDefinitionId { get; private init; }
    public Guid FormVersionId { get; private init; }
    public long PublicationRevision { get; private init; }
    public Guid WorkspaceId { get; private init; }
    public Guid SourceFileObjectId { get; private init; }
    public Guid SourceFileVersionId { get; private init; }
    public long SourceSharingVersion { get; private init; }
    public DataClassification SourceClassification { get; private init; }
    public string SourceContentSha256 { get; private init; } = string.Empty;
    public string RepresentationSha256 { get; private init; } = string.Empty;
    public bool IsDecorative { get; private init; }
    public string AlternativeText { get; private init; } = string.Empty;
    public FormDesignImagePlacement Placement { get; private init; }
    public FormDesignCrop? Crop { get; private init; }
    public byte[] Representation { get; private init; } = [];
    public Guid AuthorizedByUserId { get; private init; }
    public DateTimeOffset AuthorizedAtUtc { get; private init; }
    public DateTimeOffset? RevokedAtUtc { get; private set; }

    public static SurveyPublishedHeader Approve(WorkspaceSurveyPublication publication, Workspace workspace,
        FormDesignAsset source, Guid sourceVersion, long sharingVersion, DataClassification classification,
        byte[] representation, Guid actor, DateTimeOffset approvedAt)
    {
        return Approve(publication.TenantId, workspace, publication.Id, null, null, publication.FormDefinitionId,
            publication.FormVersionId, publication.VersionNo, source, sourceVersion, sharingVersion, classification,
            representation, actor, approvedAt);
    }

    public static SurveyPublishedHeader Approve(SurveyTarget target, PublishedSurveySchema publication, Workspace workspace,
        FormDesignAsset source, Guid sourceVersion, long sharingVersion, DataClassification classification,
        byte[] representation, Guid actor, DateTimeOffset approvedAt)
    {
        if (target.TenantId != publication.TenantId || target.Id != publication.SurveyTargetId ||
            target.PublishedSchemaId != publication.Id || target.FormDefinitionId != publication.FormDefinitionId)
            throw new ArgumentException("The reviewed header must belong to the current target publication.", nameof(publication));

        return Approve(target.TenantId, workspace, null, target.Id, publication.Id, publication.FormDefinitionId,
            publication.FormVersionId, target.VersionNo, source, sourceVersion, sharingVersion, classification,
            representation, actor, approvedAt);
    }

    private static SurveyPublishedHeader Approve(Guid tenantId, Workspace workspace, Guid? workspacePublicationId, Guid? targetId,
        Guid? publishedSchemaId, Guid formDefinitionId, Guid formVersionId, long revision, FormDesignAsset source,
        Guid sourceVersion, long sharingVersion, DataClassification classification, byte[] representation,
        Guid actor, DateTimeOffset approvedAt)
    {
        if (tenantId != workspace.TenantId || workspace.IsDeleted || workspace.Status != WorkspaceStatus.Active ||
            sourceVersion == Guid.Empty || actor == Guid.Empty || sharingVersion < 1 ||
            representation is not { Length: > 0 and <= MaximumRepresentationSize })
            throw new ArgumentException("An approved header requires a current publication and bounded image representation.");

        return new SurveyPublishedHeader
        {
            TenantId = tenantId,
            WorkspaceSurveyPublicationId = workspacePublicationId,
            SurveyTargetId = targetId,
            PublishedSurveySchemaId = publishedSchemaId,
            FormDefinitionId = formDefinitionId,
            FormVersionId = formVersionId,
            PublicationRevision = revision,
            WorkspaceId = workspace.Id,
            SourceFileObjectId = source.FileObjectId,
            SourceFileVersionId = sourceVersion,
            SourceContentSha256 = source.ContentSha256,
            SourceSharingVersion = sharingVersion,
            SourceClassification = classification,
            RepresentationSha256 = Convert.ToHexStringLower(SHA256.HashData(representation)),
            Representation = representation.ToArray(),
            IsDecorative = source.IsDecorative,
            AlternativeText = source.AlternativeText,
            Crop = source.Crop,
            Placement = source.Placement,
            AuthorizedByUserId = actor,
            AuthorizedAtUtc = approvedAt.ToUniversalTime()
        };
    }

    public void Revoke(DateTimeOffset revokedAt) => RevokedAtUtc ??= revokedAt.ToUniversalTime();
}
