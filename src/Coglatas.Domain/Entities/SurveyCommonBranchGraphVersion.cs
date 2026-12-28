using Coglatas.Domain.Common;

namespace Coglatas.Domain.Entities;

/// <summary>Binds one frozen graph to an exact common version for protected review.</summary>
public sealed class SurveyCommonBranchGraphVersion : Entity, ITenantEntity
{
    private SurveyCommonBranchGraphVersion() { }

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

    public Guid FormDefinitionId { get; private init; }
    public Guid CommonVersionId { get; private init; }
    public Guid SnapshotId { get; private init; }
    public string SnapshotDigest { get; private init; } = string.Empty;
    public DateTimeOffset CreatedAtUtc { get; private init; }

    public static SurveyCommonBranchGraphVersion Bind(FormVersion common, SurveyBranchReviewSnapshot snapshot, DateTimeOffset now)
    {
        snapshot.ReadForCommonVersion(common);
        return new SurveyCommonBranchGraphVersion
        {
            TenantId = common.TenantId,
            FormDefinitionId = common.FormDefinitionId,
            CommonVersionId = common.Id,
            SnapshotId = snapshot.Id,
            SnapshotDigest = snapshot.Digest,
            CreatedAtUtc = now.ToUniversalTime()
        };
    }
}
