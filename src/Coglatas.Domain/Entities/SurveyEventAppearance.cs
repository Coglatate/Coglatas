using Coglatas.Domain.Common;

namespace Coglatas.Domain.Entities;

/// <summary>Protected Event overrides for survey authoring. Publications have independent snapshots.</summary>
public sealed class SurveyEventAppearance : Entity, ITenantEntity
{
    private SurveyEventAppearance() { }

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
    public long Revision { get; private set; }
    public string TokensJson { get; private set; } = "{}";

    public static SurveyEventAppearance Create(ActivityEvent activityEvent) =>
        new() { TenantId = activityEvent.TenantId, EventId = activityEvent.Id };

    public void Replace(string tokensJson)
    {
        if (tokensJson == TokensJson)
            return;

        TokensJson = tokensJson;
        Revision = checked(Revision + 1);
    }
}
