using Coglatas.Domain.Common;

namespace Coglatas.Domain.Entities;

public sealed class SurveyFeedbackExportRequest : AuditableEntity, ITenantEntity
{
    private SurveyFeedbackExportRequest()
    {
    }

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

    public Guid? PresentationId { get; private init; }
    public Guid? WorkspaceSurveyPublicationId { get; private init; }
    public Guid? FormDefinitionId { get; private init; }
    public Guid? FormVersionId { get; private init; }
    public Guid RequesterId { get; private init; }
    public string Mode { get; private init; } = "";
    public string ColumnsJson { get; private init; } = "";
    public string? PublicationVersionRef { get; private init; }
    public string SourceDigest { get; private init; } = "";
    public string ReceiptRequestId { get; private init; } = "";
    public DateTimeOffset ExpiresAtUtc { get; private init; }

    public static SurveyFeedbackExportRequest Prepare(
        Guid id, Guid tenantId, Guid presentationId, Guid requesterId, string mode, string columnsJson,
        string sourceDigest, string receiptRequestId, DateTimeOffset expiresAtUtc, string? publicationVersionRef = null)
    {
        return new SurveyFeedbackExportRequest
        {
            Id = id,
            TenantId = tenantId,
            PresentationId = presentationId,
            PublicationVersionRef = publicationVersionRef,
            RequesterId = requesterId,
            Mode = mode,
            ColumnsJson = columnsJson,
            SourceDigest = sourceDigest,
            ReceiptRequestId = receiptRequestId,
            ExpiresAtUtc = expiresAtUtc
        };
    }

    public static SurveyFeedbackExportRequest PrepareWorkspaceSurvey(
        Guid id, WorkspaceSurveyPublication publication, FormVersion version, Guid requesterId, string mode,
        string columnsJson, string sourceDigest, string receiptRequestId, DateTimeOffset expiresAtUtc)
    {
        if (version.TenantId != publication.TenantId || version.FormDefinitionId != publication.FormDefinitionId)
            throw new ArgumentException("The export must use a reviewed version of its Workspace Survey.", nameof(version));

        return new SurveyFeedbackExportRequest
        {
            Id = id,
            TenantId = publication.TenantId,
            WorkspaceSurveyPublicationId = publication.Id,
            FormDefinitionId = publication.FormDefinitionId,
            FormVersionId = version.Id,
            RequesterId = requesterId,
            Mode = mode,
            ColumnsJson = columnsJson,
            SourceDigest = sourceDigest,
            ReceiptRequestId = receiptRequestId,
            ExpiresAtUtc = expiresAtUtc
        };
    }

    public bool HasValidSource => PresentationId is { } presentationId
        ? presentationId != Guid.Empty && WorkspaceSurveyPublicationId is null && FormDefinitionId is null && FormVersionId is null
        : PublicationVersionRef is null && WorkspaceSurveyPublicationId is { } publicationId && publicationId != Guid.Empty &&
          FormDefinitionId is { } formId && formId != Guid.Empty &&
          FormVersionId is { } versionId && versionId != Guid.Empty;
}

public sealed class SurveyFeedbackExportGrant : AuditableEntity, ITenantEntity
{
    private SurveyFeedbackExportGrant()
    {
    }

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

    public Guid ExportRequestId { get; private init; }
    public Guid RecipientUserId { get; private init; }
    public string ReceiptRequestId { get; private init; } = "";
    public DateTimeOffset ExpiresAtUtc { get; private init; }

    public static SurveyFeedbackExportGrant Issue(
        Guid id, SurveyFeedbackExportRequest request, string receiptRequestId, DateTimeOffset expiresAtUtc)
    {
        if (expiresAtUtc > request.ExpiresAtUtc)
            throw new ArgumentOutOfRangeException(nameof(expiresAtUtc));

        return new SurveyFeedbackExportGrant
        {
            Id = id,
            TenantId = request.TenantId,
            ExportRequestId = request.Id,
            RecipientUserId = request.RequesterId,
            ReceiptRequestId = receiptRequestId,
            ExpiresAtUtc = expiresAtUtc
        };
    }
}
