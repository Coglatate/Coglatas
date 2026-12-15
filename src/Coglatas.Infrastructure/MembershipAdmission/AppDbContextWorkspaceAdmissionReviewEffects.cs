using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.MembershipAdmission;
using Coglatas.Domain.MembershipAdmission;
using Coglatas.Infrastructure.Audit;
using Coglatas.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Infrastructure.MembershipAdmission;

/// <summary>
/// Unregistered AppDbContext composition. The command owner has already locked
/// and validated all current facts and applied the domain transitions. This
/// adapter stages the required effects without saving or committing.
/// </summary>
public sealed class AppDbContextWorkspaceAdmissionReviewEffects(ICurrentUser currentUser,
    ICurrentTenant currentTenant, IClock clock) : IWorkspaceAdmissionReviewEffects<AppDbContext>
{
    public const string RequiredReviewAuditAction = "Security.WorkspaceAdmissionReviewed";

    public async Task<bool> StageAsync(AppDbContext db, WorkspaceAdmissionActor actor, WorkspaceAdmissionScope scope,
        IReadOnlyList<WorkspaceAdmissionRequest> reviewedRequests, bool approve, CancellationToken cancellationToken)
    {
        if (!db.Database.IsNpgsql() || db.Database.CurrentTransaction is null ||
            db.ActiveTenantId != scope.TenantId || actor.TenantId != scope.TenantId ||
            !ContextMatches(actor) || reviewedRequests.Count is < 1 or > WorkspaceAdmissionReviewBatch.MaximumItems)
            return false;

        db.ChangeTracker.DetectChanges();
        var status = approve ? WorkspaceAdmissionRequestStatus.Approved : WorkspaceAdmissionRequestStatus.Rejected;
        foreach (var request in reviewedRequests)
        {
            if (request.Scope != scope || request.Status != status || request.ReviewedByUserId != actor.UserId ||
                request.ReviewedAtUtc is null || request.ApplicantUserId == actor.UserId ||
                db.Entry(request).State != EntityState.Modified)
                return false;
        }

        if (approve)
        {
            var stager = new WorkspaceAdmissionMembershipStager(db, currentTenant, currentUser, clock);
            var intents = reviewedRequests.Select(request => new WorkspaceAdmissionMembershipIntent(
                request.Id, request.ApplicantUserId)).ToArray();
            if (!await stager.StageAsync(scope.TenantId, scope.WorkspaceId, intents, cancellationToken))
                return false;
        }

        var audit = new DbAuditLogger(db, clock, currentUser, currentTenant);
        foreach (var request in reviewedRequests)
        {
            await audit.LogAsync(new AuditLogEntry(actor.UserId, RequiredReviewAuditAction,
                "WorkspaceAdmissionRequest", request.Id, WorkspaceId: scope.WorkspaceId,
                TenantId: scope.TenantId, Metadata: new Dictionary<string, object?>
                {
                    ["admissionLinkId"] = request.LinkId,
                    ["affectedUserId"] = request.ApplicantUserId,
                    ["decision"] = status.ToString()
                }), cancellationToken);
        }

        if (!ContextMatches(actor) || db.ActiveTenantId != scope.TenantId)
            throw new InvalidOperationException("Admission context changed while staging review effects.");

        return true;
    }

    private bool ContextMatches(WorkspaceAdmissionActor actor) =>
        currentUser.IsAuthenticated && currentUser.UserId == actor.UserId && currentUser.SessionId == actor.SessionId &&
        currentTenant is { IsAvailable: true, IsPlatformScope: false } && currentTenant.TenantId == actor.TenantId;
}
