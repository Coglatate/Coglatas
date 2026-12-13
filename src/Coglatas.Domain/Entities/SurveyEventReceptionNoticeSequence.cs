using Coglatas.Domain.Common;

namespace Coglatas.Domain.Entities;

/// <summary>Stores the last enrollment ordinal committed for an Event.</summary>
// PostgreSQL creates the rows and EF Core materializes them when they are read.
// ReSharper disable once ClassCannotBeInstantiated
public sealed class SurveyEventReceptionNoticeSequence : Entity, ITenantEntity
{
    private SurveyEventReceptionNoticeSequence() { }

    // ReSharper disable once UnusedAutoPropertyAccessor.Local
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

    // ReSharper disable once UnusedAutoPropertyAccessor.Local
    public Guid EventId { get; private init; }
    // ReSharper disable once UnusedAutoPropertyAccessor.Local
    public long LastEnrollmentOrdinal { get; private set; }
}
