// Keep the existing CLR namespace for consumers of the relocated contract.
// ReSharper disable once CheckNamespace
namespace Coglatas.Domain.Enums;

public enum AuditFindingReviewDecision
{
    NoIssue = 0,
    NeedsFix = 1,
    AcceptedRisk = 2
}
