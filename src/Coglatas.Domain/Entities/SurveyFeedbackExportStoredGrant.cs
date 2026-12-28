using Coglatas.Domain.Common;

namespace Coglatas.Domain.Entities;

/// <summary>A short-lived capability for a single immutable stored export completion.</summary>
public sealed class SurveyFeedbackExportStoredGrant : Entity, ITenantEntity
{
    private SurveyFeedbackExportStoredGrant() { }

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
    public Guid CompletedClaimToken { get; private init; }
    public string SourceDigest { get; private init; } = "";
    public string ManifestDigest { get; private init; } = "";
    public string ReceiptRequestId { get; private init; } = "";
    public DateTimeOffset ExpiresAtUtc { get; private init; }

    public static SurveyFeedbackExportStoredGrant? TryIssue(Guid id, SurveyFeedbackExportExecution execution,
        string manifestDigest, string receiptRequestId, DateTimeOffset now, DateTimeOffset expiresAtUtc)
    {
        if (execution.State != SurveyFeedbackExportExecutionState.Ready ||
            execution.CompletedClaimToken is not { } claim || now < execution.LastTransitionAtUtc ||
            now >= expiresAtUtc || expiresAtUtc > execution.ExpiresAtUtc ||
            id == Guid.Empty || manifestDigest.Length != 64 || !manifestDigest.All(char.IsAsciiHexDigit) ||
            string.IsNullOrWhiteSpace(receiptRequestId) || receiptRequestId.Length > 128)
            return null;

        return new SurveyFeedbackExportStoredGrant
        {
            Id = id,
            TenantId = execution.TenantId,
            RequesterId = execution.RequesterId,
            ExportRequestId = execution.ExportRequestId,
            CompletedClaimToken = claim,
            SourceDigest = execution.SourceDigest,
            ManifestDigest = manifestDigest,
            ReceiptRequestId = receiptRequestId,
            ExpiresAtUtc = expiresAtUtc.ToUniversalTime()
        };
    }
}
