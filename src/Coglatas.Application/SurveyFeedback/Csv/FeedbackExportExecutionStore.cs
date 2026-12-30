using Coglatas.Domain.Entities;

namespace Coglatas.Application.SurveyFeedback.Csv;

public sealed record FeedbackExportExecutionKey(Guid TenantId, Guid RequesterId, Guid ExportRequestId);

/// <summary>
/// Inactive, tenant/requester-scoped checkpoint store. These operations do not
/// authorize source access or delivery. Completion binds verified storage
/// evidence to the current claim's persisted reservations in one transaction.
/// </summary>
public interface IFeedbackExportExecutionStore
{
    Task<SurveyFeedbackExportExecution?> ReadAsync(FeedbackExportExecutionKey key, CancellationToken token);
    Task<SurveyFeedbackExportExecution?> TryQueueAsync(FeedbackExportExecutionKey key, CancellationToken token);
    Task<SurveyFeedbackExportExecution?> TryClaimAsync(FeedbackExportExecutionKey key, long expectedVersion,
        TimeSpan lease, CancellationToken token);
    Task<SurveyFeedbackExportExecution?> TryRenewAsync(FeedbackExportExecutionKey key, long expectedVersion,
        Guid claimToken, TimeSpan lease, CancellationToken token);
    Task<SurveyFeedbackExportExecution?> TryCompleteAsync(FeedbackExportExecutionKey key, long expectedVersion,
        Guid claimToken, VerifiedFeedbackExportArtifacts verified, CancellationToken token);
    Task<SurveyFeedbackExportExecution?> TryReleaseAsync(FeedbackExportExecutionKey key, long expectedVersion,
        Guid claimToken, CancellationToken token);
    Task<SurveyFeedbackExportExecution?> TryFailAsync(FeedbackExportExecutionKey key, long expectedVersion,
        Guid claimToken, CancellationToken token);
    Task<SurveyFeedbackExportExecution?> TryCancelAsync(FeedbackExportExecutionKey key, long expectedVersion,
        CancellationToken token);
    Task<SurveyFeedbackExportExecution?> TryRevokeAsync(FeedbackExportExecutionKey key, long expectedVersion,
        CancellationToken token);
    Task<SurveyFeedbackExportExecution?> TryExpireAsync(FeedbackExportExecutionKey key, long expectedVersion,
        CancellationToken token);
}
