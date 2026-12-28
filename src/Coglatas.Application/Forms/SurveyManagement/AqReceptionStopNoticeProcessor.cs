using Coglatas.Application.Common;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.Notifications;
using Coglatas.Domain.Entities;

namespace Coglatas.Application.Forms.SurveyManagement;

public sealed record AqReceptionStopNoticeClaim(Guid IntentId, Guid Token);

/// <summary>Claims one tenant intent and commits a bounded page with its notice and outbox rows.</summary>
public sealed class AqReceptionStopNoticeProcessor(
    IAqSurveyManagementStore store,
    AqReceptionNoticeAuthorization authorization,
    INotificationService notifications,
    IClock clock)
{
    private const int PageSize = 25;
    private static readonly TimeSpan ClaimLease = TimeSpan.FromMinutes(2);

    public Task<Result<AqReceptionStopNoticeClaim?>> ClaimNextAsync(CancellationToken cancellationToken) =>
        store.WriteAsync<AqReceptionStopNoticeClaim?>(async token =>
        {
            var now = clock.UtcNow;
            var available = await store.PageAsync<SurveyReceptionStopNoticeIntent>(
                row => row.CompletedAt == null && (row.ClaimExpiresAt == null || row.ClaimExpiresAt <= now),
                null, 1, token);
            var intent = available.SingleOrDefault();
            var claimed = intent?.TryClaim(now, ClaimLease);
            return Result<AqReceptionStopNoticeClaim?>.Success(
                intent is not null && claimed is { } claimToken ? new(intent.Id, claimToken) : null);
        }, cancellationToken);

    public Task<Result<bool>> ProcessPageAsync(AqReceptionStopNoticeClaim claim, CancellationToken cancellationToken) =>
        store.WriteAsync(async token =>
        {
            var intent = await store.FindAsync<SurveyReceptionStopNoticeIntent>(
                row => row.Id == claim.IntentId, token);
            if (intent is null || !intent.OwnsClaim(claim.Token, clock.UtcNow))
                return LostClaim();

            var candidates = await store.PageAsync<SurveyReceptionNoticeSubscription>(
                row => row.EventId == intent.EventId && row.Enabled && row.EnrollmentOrdinal <= intent.EnrollmentWatermark,
                intent.LastSubscriptionId, PageSize + 1, token);

            Guid? next = null;
            foreach (var candidate in candidates.Take(PageSize))
            {
                next = candidate.Id;
                var key = AqReceptionNotice.LogicalKey(
                    intent.SurveyTargetId, intent.StopRevision, candidate.Id, candidate.VersionNo);
                var scope = await authorization.ResolveAsync(intent.SurveyTargetId, candidate.UserId, key, token);
                if (scope is { } current && current.EventId == intent.EventId)
                    await notifications.StageAqReceptionStopAsync(candidate.UserId, intent.SurveyTargetId,
                        intent.StopRevision, candidate.Id, candidate.VersionNo, token);
            }

            return intent.TryFinishPage(claim.Token, next, candidates.Count > PageSize, clock.UtcNow)
                ? Result<bool>.Success(true)
                : LostClaim();
        }, cancellationToken);

    private static Result<bool> LostClaim() => Result<bool>.Failure(
        new ApplicationErrorDetail("ReceptionNoticeClaimLost", "The Event reception notice claim is no longer current."));
}
