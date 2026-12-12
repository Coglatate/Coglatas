using Coglatas.Domain.Common;

namespace Coglatas.Domain.Entities;

/// <summary>
/// An immutable reserved artifact identity. Retain old claims after lease
/// recovery so that cleanup can reconcile writes whose outcome is unknown.
/// A reservation is not proof of stored bytes or a delivery grant.
/// </summary>
public sealed class SurveyFeedbackExportArtifactReservation : Entity, ITenantEntity
{
    private SurveyFeedbackExportArtifactReservation() { }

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
    public Guid RequesterId { get; private init; }
    public Guid ClaimToken { get; private init; }
    public SurveyFeedbackExportArtifactFormat Format { get; private init; }
    public long ContentLength { get; private init; }
    public string ContentSha256 { get; private init; } = "";
    public string SourceDigest { get; private init; } = "";
    public DateTimeOffset ReservedAtUtc { get; private init; }

    public static IReadOnlyList<SurveyFeedbackExportArtifactReservation>? TryReserve(
        SurveyFeedbackExportExecution execution, Guid claimToken, DateTimeOffset now,
        IReadOnlyList<SurveyFeedbackExportArtifactManifest?> manifests)
    {
        var validated = execution.TryComplete(claimToken, now, manifests);
        if (validated is null)
            return null;

        // The domain completion proposal is used only to validate the complete
        // claim-bound set; it does not publish Ready or attest storage.
        return validated.Artifacts.Select(item => new SurveyFeedbackExportArtifactReservation
        {
            Id = item.ArtifactId,
            TenantId = item.TenantId,
            ExportRequestId = item.ExportRequestId,
            RequesterId = execution.RequesterId,
            ClaimToken = item.ClaimToken,
            Format = item.Format,
            ContentLength = item.ContentLength,
            ContentSha256 = item.ContentSha256,
            SourceDigest = item.SourceDigest,
            ReservedAtUtc = now.ToUniversalTime()
        }).ToArray();
    }

    public SurveyFeedbackExportArtifactManifest ToManifest() =>
        new(TenantId, ExportRequestId, ClaimToken, Format, Id, ContentLength, ContentSha256, SourceDigest);
}
