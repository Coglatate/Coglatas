using Coglatas.Domain.Common;
using Coglatas.Domain.Enums;

namespace Coglatas.Domain.Entities;

public enum WorkspaceSurveyReceptionState
{
    Open,
    ManualStop,
    NotStarted,
    WindowExpired
}

public sealed class WorkspaceSurveyPublication : AuditableEntity, ITenantEntity
{
    private WorkspaceSurveyPublication()
    {
    }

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
    public Guid FormVersionId { get; private set; }
    public bool IsReceptionOpen { get; private set; }
    public bool RequiresConfirmation { get; private set; }
    public DateTimeOffset? ReceptionOpensAtUtc { get; private set; }
    public DateTimeOffset? ReceptionClosesAtUtc { get; private set; }
    public long VersionNo { get; private set; } = 1;

    public static WorkspaceSurveyPublication Publish(Workspace workspace, FormDefinition definition, FormVersion version)
    {
        if (workspace.IsDeleted || workspace.Status != WorkspaceStatus.Active ||
            workspace.TenantId != definition.TenantId || definition.WorkspaceId != workspace.Id)
        {
            throw new ArgumentException("The Survey must belong to the active Workspace.", nameof(definition));
        }

        EnsurePublishedVersion(definition, version);
        return new WorkspaceSurveyPublication
        {
            TenantId = workspace.TenantId,
            FormDefinitionId = definition.Id,
            FormVersionId = version.Id,
            IsReceptionOpen = true
        };
    }

    public void SelectVersion(long expectedVersionNo, FormDefinition definition, FormVersion version)
    {
        var nextVersion = SurveyVersion.Next(VersionNo, expectedVersionNo);
        if (definition.Id != FormDefinitionId || definition.TenantId != TenantId)
            throw new ArgumentException("Only a reviewed question version of the owning Survey can be selected.", nameof(definition));

        EnsurePublishedVersion(definition, version);
        FormVersionId = version.Id;
        VersionNo = nextVersion;
    }

    public void SetReception(long expectedVersionNo, bool open)
    {
        VersionNo = SurveyVersion.Next(VersionNo, expectedVersionNo);
        IsReceptionOpen = open;
    }

    public void SetSubmissionReview(long expectedVersionNo, bool required)
    {
        VersionNo = SurveyVersion.Next(VersionNo, expectedVersionNo);
        RequiresConfirmation = required;
    }

    public void SetReceptionWindow(long expectedVersionNo, DateTimeOffset? opensAt, DateTimeOffset? closesAt)
    {
        if (opensAt >= closesAt)
            throw new ArgumentException("Reception must close after it opens.", nameof(closesAt));

        VersionNo = SurveyVersion.Next(VersionNo, expectedVersionNo);
        ReceptionOpensAtUtc = opensAt?.ToUniversalTime();
        ReceptionClosesAtUtc = closesAt?.ToUniversalTime();
    }

    public WorkspaceSurveyReceptionState ReceptionAt(DateTimeOffset instant)
    {
        if (!IsReceptionOpen)
            return WorkspaceSurveyReceptionState.ManualStop;
        if (instant < ReceptionOpensAtUtc)
            return WorkspaceSurveyReceptionState.NotStarted;
        return instant >= ReceptionClosesAtUtc ? WorkspaceSurveyReceptionState.WindowExpired : WorkspaceSurveyReceptionState.Open;
    }

    public void AdvancePublicEntryVersion(long expectedVersionNo) =>
        VersionNo = SurveyVersion.Next(VersionNo, expectedVersionNo);

    private static void EnsurePublishedVersion(FormDefinition definition, FormVersion version)
    {
        if (definition.IsDeleted || definition.Status == FormStatus.Archived || definition.Purpose != FormPurpose.Survey ||
            version.TenantId != definition.TenantId || version.FormDefinitionId != definition.Id)
        {
            throw new ArgumentException("The question version must be published for this Survey.", nameof(version));
        }
    }
}
