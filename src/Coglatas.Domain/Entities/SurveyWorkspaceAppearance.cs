using Coglatas.Domain.Common;

namespace Coglatas.Domain.Entities;

/// <summary>Protected Workspace overrides for survey authoring. Publications have independent snapshots.</summary>
public sealed class SurveyWorkspaceAppearance : Entity, ITenantEntity
{
    private SurveyWorkspaceAppearance() { }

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

    public Guid WorkspaceId { get; private init; }
    public long Revision { get; private set; }
    public string TokensJson { get; private set; } = "{}";

    public static SurveyWorkspaceAppearance Create(Workspace workspace) =>
        new() { TenantId = workspace.TenantId, WorkspaceId = workspace.Id };

    public void Replace(string tokensJson)
    {
        if (tokensJson == TokensJson)
            return;

        TokensJson = tokensJson;
        Revision = checked(Revision + 1);
    }
}
