using Coglatas.Domain.Common;

namespace Coglatas.Domain.Entities;

/// <summary>Stores the last enrollment ordinal committed for an Event.</summary>
public sealed class SurveyEventReceptionNoticeSequence : Entity, ITenantEntity
{
    private SurveyEventReceptionNoticeSequence() { }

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
    public long LastEnrollmentOrdinal { get; private set; }
}
