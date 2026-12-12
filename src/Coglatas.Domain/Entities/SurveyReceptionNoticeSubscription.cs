using Coglatas.Domain.Common;

namespace Coglatas.Domain.Entities;

public sealed class SurveyReceptionNoticeSubscription : Entity, ITenantEntity
{
    private SurveyReceptionNoticeSubscription() { }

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
    public Guid UserId { get; private init; }
    public bool Enabled { get; private set; }

    // EF Core assigns the ordinal returned by PostgreSQL after enrollment.
    // ReSharper disable once UnusedAutoPropertyAccessor.Local
    public long EnrollmentOrdinal { get; private set; }
    public long VersionNo { get; private set; } = 1;

    public static SurveyReceptionNoticeSubscription Enroll(ActivityEvent activity, Guid userId)
    {
        if (userId == Guid.Empty)
            throw new ArgumentException("Enrollment requires a current Event operator.", nameof(userId));

        return new SurveyReceptionNoticeSubscription
        {
            TenantId = activity.TenantId,
            EventId = activity.Id,
            UserId = userId,
            Enabled = true
        };
    }

    public void SetEnabled(long expectedVersionNo, bool enabled)
    {
        var nextVersion = SurveyVersion.Next(VersionNo, expectedVersionNo);
        if (Enabled == enabled)
            return;
        Enabled = enabled;
        VersionNo = nextVersion;
    }
}
