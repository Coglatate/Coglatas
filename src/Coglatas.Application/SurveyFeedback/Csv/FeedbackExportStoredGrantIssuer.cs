using Coglatas.Application.Common;

namespace Coglatas.Application.SurveyFeedback.Csv;

public interface IFeedbackExportStoredGrantBoundary
{
    public const string IssuanceAuditAction = "SurveyFeedbackStoredExportGrantIssued";

    Task<Result<FeedbackCsvGrantResponse>> IssueAsync(FeedbackExportExecutionKey key, string idempotencyKey,
        string receiptRequestId, CancellationToken token);
}

/// <summary>Inactive application entry point for grant issuance against persisted Ready exports.</summary>
public sealed class FeedbackExportStoredGrantIssuer(IFeedbackExportStoredGrantBoundary boundary)
{
    public Task<Result<FeedbackCsvGrantResponse>> IssueAsync(FeedbackExportExecutionKey key, string? idempotencyKey,
        string receiptRequestId, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        var error = FeedbackCsvService.ValidateKey(idempotencyKey);
        if (error is not null)
            return Task.FromResult(Result<FeedbackCsvGrantResponse>.Failure(error));

        if (key.TenantId == Guid.Empty || key.RequesterId == Guid.Empty || key.ExportRequestId == Guid.Empty ||
            string.IsNullOrWhiteSpace(receiptRequestId) || receiptRequestId.Length > 128)
            return Task.FromResult(Result<FeedbackCsvGrantResponse>.Failure(
                new ApplicationErrorDetail("NotFound", "The export is no longer available.")));

        return boundary.IssueAsync(key, idempotencyKey!, receiptRequestId, token);
    }
}
