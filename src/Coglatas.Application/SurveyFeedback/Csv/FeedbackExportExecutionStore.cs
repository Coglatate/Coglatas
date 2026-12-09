using Coglatas.Domain.Entities;

namespace Coglatas.Application.SurveyFeedback.Csv;

public sealed record FeedbackExportExecutionKey(Guid TenantId, Guid RequesterId, Guid ExportRequestId);

/// <summary>
/// Inactive, tenant/requester-scoped checkpoint store. These operations do not
/// authorize source access or delivery. Ready is established only through the
/// separate completion store, using durable reservations and verified bytes.
/// </summary>
public interface IFeedbackExportExecutionStore
{
    Task<SurveyFeedbackExportExecution?> ReadAsync(FeedbackExportExecutionKey key, CancellationToken token);
    Task<SurveyFeedbackExportExecution?> TryQueueAsync(FeedbackExportExecutionKey key, CancellationToken token);
    Task<SurveyFeedbackExportExecution?> TryClaimAsync(FeedbackExportExecutionKey key, long expectedVersion,
        TimeSpan lease, CancellationToken token);
    Task<SurveyFeedbackExportExecution?> TryRenewAsync(FeedbackExportExecutionKey key, long expectedVersion,
        Guid claimToken, TimeSpan lease, CancellationToken token);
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

/// <summary>
/// The inactive completion boundary. Implementations must revalidate current
/// authority and source and atomically persist the completion audit. This
/// does not authorize delivery.
/// </summary>
public interface IFeedbackExportCompletionStore
{
    Task<SurveyFeedbackExportExecution?> TryCompleteAsync(FeedbackExportExecutionKey key,
        long expectedVersion, Guid claimToken, CancellationToken token);
}

/// <summary>
/// Current requester and source decision for the exact persisted execution.
/// The production adapter must use the current tenant-scoped repository and
/// must not create an HTTP session or grant a worker additional privileges.
/// </summary>
public interface IFeedbackExportCompletionAuthority
{
    Task<PresentationFeedbackScope?> ResolveCompletionAsync(FeedbackExportExecutionKey key,
        SurveyFeedbackExportExecution execution, CancellationToken token);
}
