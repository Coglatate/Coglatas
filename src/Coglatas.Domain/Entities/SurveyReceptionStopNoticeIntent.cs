using Coglatas.Domain.Common;

namespace Coglatas.Domain.Entities;

/// <summary>A committed target stop and the exact Event enrollment boundary for bounded delivery.</summary>
public sealed class SurveyReceptionStopNoticeIntent : Entity, ITenantEntity
{
    private SurveyReceptionStopNoticeIntent() { }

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

    public Guid EventId { get; private init; }
    public Guid SurveyTargetId { get; private init; }
    public long StopRevision { get; private init; }
    public long EnrollmentWatermark { get; private init; }
    public DateTimeOffset RecordedAt { get; private init; }

    public Guid? LastSubscriptionId { get; private set; }
    public Guid? ClaimToken { get; private set; }
    public DateTimeOffset? ClaimExpiresAt { get; private set; }
    public DateTimeOffset? CompletedAt { get; private set; }
    public long VersionNo { get; private set; } = 1;

    public static SurveyReceptionStopNoticeIntent Record(
        SurveyTarget target, long enrollmentWatermark, DateTimeOffset recordedAt)
    {
        if (!target.ReceptionStopped || target.VersionNo < 1 || enrollmentWatermark < 0)
            throw new ArgumentException("A notice intent requires a stopped target revision and a valid enrollment boundary.");

        return new SurveyReceptionStopNoticeIntent
        {
            TenantId = target.TenantId,
            EventId = target.EventId,
            SurveyTargetId = target.Id,
            StopRevision = target.VersionNo,
            EnrollmentWatermark = enrollmentWatermark,
            RecordedAt = recordedAt
        };
    }

    public Guid? TryClaim(DateTimeOffset now, TimeSpan lease)
    {
        ArgumentOutOfRangeException.ThrowIfLessThanOrEqual(lease, TimeSpan.Zero);
        if (CompletedAt is not null || ClaimExpiresAt > now)
            return null;

        ClaimToken = Guid.NewGuid();
        ClaimExpiresAt = now + lease;
        VersionNo = checked(VersionNo + 1);
        return ClaimToken;
    }

    public bool OwnsClaim(Guid token, DateTimeOffset now) =>
        token != Guid.Empty && ClaimToken == token && ClaimExpiresAt > now && CompletedAt is null;

    public bool TryFinishPage(Guid token, Guid? lastSubscriptionId, bool hasMore, DateTimeOffset now)
    {
        if (!OwnsClaim(token, now) || (hasMore && lastSubscriptionId is null))
            return false;
        if (lastSubscriptionId is Guid id && (id == Guid.Empty || LastSubscriptionId?.CompareTo(id) >= 0))
            return false;

        LastSubscriptionId = lastSubscriptionId ?? LastSubscriptionId;
        CompletedAt = hasMore ? null : now;
        ClaimToken = null;
        ClaimExpiresAt = null;
        VersionNo = checked(VersionNo + 1);
        return true;
    }
}
