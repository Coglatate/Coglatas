using Coglatas.Domain.Common;

namespace Coglatas.Domain.Entities;

public enum SurveyDefaultTemplateMode { Inherit, Disabled, Default, Required }

public sealed class SurveyDefaultTemplatePolicy : Entity, ITenantEntity
{
    private SurveyDefaultTemplatePolicy() { }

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
    public Guid? WorkspaceId { get; private init; }
    public SurveyDefaultTemplateMode Mode { get; private set; }
    public Guid? TemplateId { get; private set; }
    public Guid? TemplateVersionId { get; private set; }
    public long Revision { get; private set; }

    public static SurveyDefaultTemplatePolicy Create(Guid tenantId, Guid? workspaceId)
    {
        if (tenantId == Guid.Empty || workspaceId == Guid.Empty)
            throw new ArgumentException("A default Survey template policy requires a valid scope.");
        return new SurveyDefaultTemplatePolicy { TenantId = tenantId, WorkspaceId = workspaceId };
    }

    public void Update(long expectedRevision, SurveyDefaultTemplateMode mode, SurveyTemplateVersion? version)
    {
        if (!Enum.IsDefined(mode) || (mode == SurveyDefaultTemplateMode.Inherit && WorkspaceId is null) ||
            (mode is SurveyDefaultTemplateMode.Default or SurveyDefaultTemplateMode.Required) != (version is not null) ||
            (version is not null && version.TenantId != TenantId))
            throw new ArgumentException("Supply a valid policy and its pinned published template version.");

        Revision = SurveyVersion.Next(Revision, expectedRevision);
        Mode = mode;
        TemplateId = version?.TemplateId;
        TemplateVersionId = version?.Id;
    }
}
