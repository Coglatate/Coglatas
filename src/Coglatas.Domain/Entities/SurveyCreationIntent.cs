using Coglatas.Domain.Common;

namespace Coglatas.Domain.Entities;

public sealed class SurveyCreationIntent : Entity, ITenantEntity
{
    private SurveyCreationIntent() { }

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
    public Guid ActorId { get; private init; }
    public Guid IntentId { get; private init; }
    public Guid FormId { get; private init; }
    public string RequestDigest { get; private init; } = string.Empty;

    public static SurveyCreationIntent Record(FormDefinition form, Guid intentId, string requestDigest)
    {
        if (intentId == Guid.Empty || requestDigest.Length != 64)
            throw new ArgumentException("Supply a valid Survey creation intent.");
        return new SurveyCreationIntent
        {
            TenantId = form.TenantId, ActorId = form.CreatedByUserId, IntentId = intentId,
            FormId = form.Id, RequestDigest = requestDigest
        };
    }
}
