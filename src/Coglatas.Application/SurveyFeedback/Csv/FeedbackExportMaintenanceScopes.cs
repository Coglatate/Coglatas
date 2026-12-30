namespace Coglatas.Application.SurveyFeedback.Csv;

/// <summary>
/// An internal maintenance scope, also usable as an exclusive continuation.
/// The tenant and retry limit bind the position to its selection policy;
/// the position carries no authorization or execution claim.
/// </summary>
public readonly record struct FeedbackExportMaintenanceScopePosition(
    Guid TenantId, Guid RequesterId, int MaximumAttempts);

/// <summary>
/// Discover distinct requester scopes with potential checkpoint reconciliation
/// or retired-claim cleanup work within one explicitly authorized tenant.
/// Discovery does not impersonate requesters or grant source/artifact access.
/// Only an independently authorized maintenance host may consume this result.
/// </summary>
public interface IFeedbackExportMaintenanceScopes
{
    Task<IReadOnlyList<FeedbackExportMaintenanceScopePosition>> ListPageAsync(Guid tenantId,
        int maximumAttempts, FeedbackExportMaintenanceScopePosition? after, int limit,
        CancellationToken cancellationToken);
}
