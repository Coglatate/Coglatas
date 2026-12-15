using Coglatas.Domain.Common;
using Coglatas.Domain.Enums;

namespace Coglatas.Domain.Entities;

public sealed class FormDefinition : SoftDeletableEntity, ITenantEntity
{
    private FormDefinition()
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
    public const int MaximumConfirmationMessageLength = 1000;

    public Guid? WorkspaceId { get; private set; }
    public Guid? GroupId { get; private init; }
    public Guid? ProjectId { get; private init; }
    public Guid CreatedByUserId { get; private init; }
    public string Title { get; private set; } = string.Empty;
    public string? Description { get; private set; }
    public string? WorkspaceConfirmationMessage { get; private set; }
    public string? WorkspaceContentSettingsJson { get; private set; }
    public bool WorkspaceTeachersExcluded { get; private set; }
    public bool WorkspaceAdministratorsExcluded { get; private set; }
    public long WorkspaceSharingRevision { get; private set; } = 1;
    public FormPurpose Purpose { get; private init; }
    public FormStatus Status { get; private set; } = FormStatus.Draft;
    public long VersionNo { get; private set; } = 1;

    public static FormDefinition Create(
        Guid tenantId, Guid createdByUserId, Guid? workspaceId, Guid? groupId, Guid? projectId,
        FormPurpose purpose, string title, string? description = null)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(title);
        if (tenantId == Guid.Empty || createdByUserId == Guid.Empty
            || workspaceId == Guid.Empty || groupId == Guid.Empty || projectId == Guid.Empty
            || new[] { workspaceId, groupId, projectId }.Count(id => id.HasValue) != 1
            || !Enum.IsDefined(purpose))
        {
            throw new ArgumentException("A form needs a tenant, creator, purpose and exactly one owning scope.");
        }

        return new FormDefinition
        {
            TenantId = tenantId,
            CreatedByUserId = createdByUserId,
            WorkspaceId = workspaceId,
            GroupId = groupId,
            ProjectId = projectId,
            Purpose = purpose,
            Title = title,
            Description = description
        };
    }

    public void UpdateMetadata(long expectedVersionNo, string title, string? description)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(title);
        if (VersionNo != expectedVersionNo || IsDeleted || Status != FormStatus.Draft)
            throw new InvalidOperationException("Only the current survey may update its metadata.");

        Title = title;
        Description = description;
    }

    public WorkspaceSurveyContentSettings? ReadWorkspaceContentSettings() => WorkspaceContentSettingsJson is { } json
        ? SurveySchemaSnapshot.ReadPart<WorkspaceSurveyContentSettings>(json)
        : null;

    public void UpdateWorkspaceSurveyContent(WorkspaceSurveyContentPatch patch)
    {
        var currentWorkspaceSurvey = WorkspaceId is not null && Purpose == FormPurpose.Survey &&
            VersionNo == patch.ExpectedVersionNo && !IsDeleted;
        var confirmationMessage = WorkspaceConfirmationMessage;
        var contentSettingsJson = WorkspaceContentSettingsJson;
        if (patch.Confirmation is { } confirmation)
        {
            if (!currentWorkspaceSurvey || Status == FormStatus.Archived)
                throw new InvalidOperationException("Only the current Workspace survey can set its confirmation message.");
            var message = confirmation.Message;
            if (message is { Length: > MaximumConfirmationMessageLength } ||
                message?.Any(character => char.IsControl(character) && character is not ('\r' or '\n' or '\t')) == true)
                throw new ArgumentException("The confirmation message must be plain text of at most 1000 characters.", nameof(patch.Confirmation));
            confirmationMessage = string.IsNullOrWhiteSpace(message) ? null : message.Trim().ReplaceLineEndings("\n");
        }

        if (patch.Localization is { } localization)
        {
            if (!currentWorkspaceSurvey || Status != FormStatus.Draft)
                throw new InvalidOperationException("Only the current Workspace survey can set its content language.");
            try
            {
                contentSettingsJson = localization.Settings is { } settings ? SurveySchemaSnapshot.WritePart(settings.Normalize()) : null;
            }
            catch (ArgumentException exception)
            {
                throw new ArgumentException(exception.Message, nameof(patch.Localization), exception);
            }
        }

        WorkspaceConfirmationMessage = confirmationMessage;
        WorkspaceContentSettingsJson = contentSettingsJson;
    }

    public void ChangeWorkspaceSurveySharing(WorkspaceSurveySharingChange change)
    {
        if (WorkspaceId is null || GroupId is not null || ProjectId is not null ||
            Purpose != FormPurpose.Survey || IsDeleted || Status == FormStatus.Archived ||
            change.ActorId == Guid.Empty || CreatedByUserId != change.ActorId || WorkspaceSharingRevision != change.ExpectedRevision)
            throw new InvalidOperationException("Only the current Workspace Survey owner may change sharing.");
        if (WorkspaceTeachersExcluded == !change.ShareWithTeachers && WorkspaceAdministratorsExcluded == !change.ShareWithAdministrators)
            return;

        WorkspaceSharingRevision = checked(WorkspaceSharingRevision + 1);
        WorkspaceTeachersExcluded = !change.ShareWithTeachers;
        WorkspaceAdministratorsExcluded = !change.ShareWithAdministrators;
    }

    public void SetWorkspaceSurveyArchived(bool archive)
    {
        if (WorkspaceId is null || Purpose != FormPurpose.Survey || IsDeleted ||
            Status != (archive ? FormStatus.Draft : FormStatus.Archived))
            throw new InvalidOperationException("Only a Workspace Survey can transition to or from archives.");

        Status = archive ? FormStatus.Archived : FormStatus.Draft;
    }

    public void SetEventSurveyArchived(bool archive)
    {
        if ((ProjectId is null && GroupId is null) || Purpose != FormPurpose.Survey || IsDeleted ||
            Status != (archive ? FormStatus.Draft : FormStatus.Archived))
            throw new InvalidOperationException("Only a Project or Group Survey can transition to or from archives.");

        Status = archive ? FormStatus.Archived : FormStatus.Draft;
    }

    public void AdvancePublicationVersion(long expectedVersionNo)
    {
        if (IsDeleted || Status == FormStatus.Archived)
            throw new InvalidOperationException("An archived form cannot publish another version.");

        VersionNo = SurveyVersion.Next(VersionNo, expectedVersionNo);
    }
}

public sealed class FormVersion : AuditableEntity, ITenantEntity
{
    private FormVersion()
    {
    }

    private readonly List<FormFieldDefinition> _fields = [];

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
    public int Number { get; private init; }
    public string SnapshotJson { get; private init; } = string.Empty;
    public DateTimeOffset PublishedAtUtc { get; private init; }
    public string? WorkspaceAppearanceSnapshotJson { get; private init; }
    public string? WorkspaceBranchSnapshotJson { get; private init; }
    public string? WorkspaceConfirmationMessage { get; private init; }
    public string? WorkspaceLocalizedContentSnapshotJson { get; private init; }
    // The existing column also records the reason for a reviewed publication without analytical lineage.
    public string? CompatibilityChangeReason { get; private set; }
    public IReadOnlyList<FormFieldDefinition> Fields => _fields.AsReadOnly();

    public static FormVersion Publish(
        FormDefinition definition, int number, IReadOnlyList<SurveyField> fields, DateTimeOffset publishedAt,
        string? changeReason = null, WorkspaceFormAppearance? workspaceAppearance = null,
        SurveyBranchSnapshot? workspaceBranches = null)
    {
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(number);
        if (workspaceAppearance is not null && (definition.WorkspaceId is null || definition.Purpose != FormPurpose.Survey))
            throw new ArgumentException("Only Workspace surveys support a pinned Workspace appearance.", nameof(workspaceAppearance));

        if (workspaceBranches is not null && (definition.WorkspaceId is null || definition.Purpose != FormPurpose.Survey))
            throw new ArgumentException("Only Workspace surveys support a pinned branch layout.", nameof(workspaceBranches));
        workspaceBranches?.RequirePublishedFields(fields);

        var snapshot = SurveySchemaSnapshot.Write(fields);
        SurveySections.Validate(SurveySections.FromFields(fields), fields, publishing: true);
        var version = new FormVersion
        {
            TenantId = definition.TenantId,
            FormDefinitionId = definition.Id,
            Number = number,
            SnapshotJson = snapshot,
            WorkspaceAppearanceSnapshotJson = workspaceAppearance?.WriteSnapshot(),
            WorkspaceBranchSnapshotJson = workspaceBranches?.Json,
            WorkspaceConfirmationMessage = definition.WorkspaceConfirmationMessage,
            WorkspaceLocalizedContentSnapshotJson = definition.ReadWorkspaceContentSettings() is { } content
                ? SurveySchemaSnapshot.WritePart(new WorkspaceSurveyLocalizedContent(
                    content.DefaultLanguage, definition.Description, content.InstructionsJa, content.InstructionsEn))
                : null,
            PublishedAtUtc = publishedAt.ToUniversalTime(),
            CompatibilityChangeReason = changeReason
        };
        version._fields.AddRange(SurveySchemaSnapshot.ReadPart<SurveyField[]>(version.SnapshotJson).Select((field, order) =>
            FormFieldDefinition.Create(version.TenantId, version.Id, null, field, order)));
        return version;
    }

    public static FormVersion PublishCorrection(
        FormDefinition definition, FormVersion previous, int number, IReadOnlyList<SurveyField> fields,
        DateTimeOffset publishedAt, string changeReason, WorkspaceFormAppearance? workspaceAppearance = null,
        SurveyBranchSnapshot? workspaceBranches = null)
    {
        if (definition.Purpose != FormPurpose.Survey || previous.TenantId != definition.TenantId ||
            previous.FormDefinitionId != definition.Id || previous.Number != number - 1 ||
            previous.PublishedAtUtc > publishedAt)
        {
            throw new ArgumentException("A common correction must directly follow a version of its own Survey form.");
        }

        ArgumentException.ThrowIfNullOrWhiteSpace(changeReason);
        var version = Publish(definition, number, fields, publishedAt, workspaceAppearance: workspaceAppearance,
            workspaceBranches: workspaceBranches);
        FormFieldDefinition.LinkCorrections(previous.Fields, version._fields);
        version.CompatibilityChangeReason = changeReason.Trim();
        return version;
    }

    public SurveyBranchSnapshot? ReadWorkspaceBranches() => WorkspaceBranchSnapshotJson is { } snapshot
        ? SurveyBranchSnapshot.ReadForReviewedDraft(snapshot, SurveySchemaSnapshot.ReadPart<SurveyField[]>(SnapshotJson))
        : null;

    public WorkspaceSurveyLocalizedContent? ReadWorkspaceLocalizedContent() => WorkspaceLocalizedContentSnapshotJson is { } json
        ? SurveySchemaSnapshot.ReadPart<WorkspaceSurveyLocalizedContent>(json)
        : null;

    public WorkspaceFormAppearance? ReadWorkspaceAppearance() => WorkspaceAppearanceSnapshotJson is { } snapshot
        ? WorkspaceFormAppearance.ReadSnapshot(snapshot)
        : null;
}

public sealed class TargetQuestionSetVersion : AuditableEntity, ITenantEntity
{
    private TargetQuestionSetVersion()
    {
    }

    private readonly List<FormFieldDefinition> _fields = [];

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
    public Guid SurveyTargetId { get; private init; }
    public int Number { get; private init; }
    public string SnapshotJson { get; private init; } = string.Empty;
    public DateTimeOffset PublishedAtUtc { get; private init; }
    public string? CompatibilityChangeReason { get; private set; }
    public IReadOnlyList<FormFieldDefinition> Fields => _fields.AsReadOnly();

    public static TargetQuestionSetVersion Publish(
        SurveyTarget target, int number, IReadOnlyList<SurveyField> fields, DateTimeOffset publishedAt,
        string? changeReason = null)
    {
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(number);
        var snapshot = SurveySchemaSnapshot.Write(fields);
        SurveySections.Validate(SurveySections.FromFields(fields), fields, publishing: true);
        var version = FromSnapshot(target, number, snapshot, publishedAt);
        version.CompatibilityChangeReason = changeReason;
        return version;
    }

    internal TargetQuestionSetVersion CopyForBranchPublication(SurveyTarget target, int number, DateTimeOffset publishedAt) =>
        FromSnapshot(target, number, SnapshotJson, publishedAt);

    private static TargetQuestionSetVersion FromSnapshot(
        SurveyTarget target, int number, string snapshot, DateTimeOffset publishedAt)
    {
        var version = new TargetQuestionSetVersion
        {
            TenantId = target.TenantId,
            SurveyTargetId = target.Id,
            Number = number,
            SnapshotJson = snapshot,
            PublishedAtUtc = publishedAt.ToUniversalTime()
        };
        version._fields.AddRange(SurveySchemaSnapshot.ReadPart<SurveyField[]>(version.SnapshotJson).Select((field, order) =>
            FormFieldDefinition.Create(version.TenantId, null, version.Id, field, order)));
        return version;
    }

    public static TargetQuestionSetVersion PublishCorrection(
        SurveyTarget target, TargetQuestionSetVersion previous, int number, IReadOnlyList<SurveyField> fields,
        DateTimeOffset publishedAt, string changeReason)
    {
        if (previous.TenantId != target.TenantId || previous.SurveyTargetId != target.Id ||
            previous.Number >= number || previous.PublishedAtUtc > publishedAt)
        {
            throw new ArgumentException("A correction must follow a version of the same Survey target.");
        }

        ArgumentException.ThrowIfNullOrWhiteSpace(changeReason);
        var version = Publish(target, number, fields, publishedAt);
        FormFieldDefinition.LinkCorrections(previous.Fields, version._fields);
        version.CompatibilityChangeReason = changeReason.Trim();
        return version;
    }
}

public sealed class FormFieldDefinition : AuditableEntity, ITenantEntity
{
    private FormFieldDefinition()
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
    public Guid? FormVersionId { get; private set; }
    public Guid? TargetQuestionSetVersionId { get; private set; }
    public string FieldKey { get; private init; } = string.Empty;
    public string Label { get; private init; } = string.Empty;
    public SurveyFieldType FieldType { get; private init; }
    public int SortOrder { get; private init; }
    public bool IsRequired { get; private init; }
    public string OptionsJson { get; private init; } = string.Empty;
    public string? ConstraintsJson { get; private init; }
    public Guid? CompatiblePreviousFieldId { get; private set; }
    public Guid? CompatibilityRootFieldId { get; private set; }

    public bool IsCompatibleCorrectionOf(SurveyField field) =>
        HasSameAnswerContract(ToSurveyField(), field);

    internal static FormFieldDefinition Create(
        Guid tenantId, Guid? commonVersionId, Guid? additionalVersionId, SurveyField field, int order) =>
        new()
        {
            TenantId = tenantId,
            FormVersionId = commonVersionId,
            TargetQuestionSetVersionId = additionalVersionId,
            FieldKey = field.FieldKey,
            Label = field.Label,
            FieldType = field.Type,
            SortOrder = order,
            IsRequired = field.Required,
            OptionsJson = SurveySchemaSnapshot.WritePart(field.Options),
            ConstraintsJson = field.Constraints is null ? null : SurveySchemaSnapshot.WritePart(field.Constraints)
        };

    internal static void LinkCorrections(IReadOnlyList<FormFieldDefinition> previous, IReadOnlyList<FormFieldDefinition> next)
    {
        if (previous.Count != next.Count)
        {
            throw new ArgumentException("A correction must keep the published field set.");
        }

        var previousByOrder = previous.OrderBy(field => field.SortOrder).ToArray();
        for (var index = 0; index < next.Count; index++)
        {
            var prior = previousByOrder[index];
            var field = next[index];
            if (!prior.IsCompatibleCorrectionOf(field.ToSurveyField()))
            {
                throw new ArgumentException("A correction must preserve the published answer contract.");
            }
            field.CompatiblePreviousFieldId = prior.Id;
            field.CompatibilityRootFieldId = prior.CompatibilityRootFieldId ?? prior.Id;
        }
    }

    internal static bool HasSameAnswerContract(SurveyField previous, SurveyField next) =>
        string.Equals(previous.FieldKey, next.FieldKey, StringComparison.Ordinal) &&
        previous.Type == next.Type && previous.Required == next.Required &&
        HasSameAnswerConstraints(previous.Constraints, next.Constraints) &&
        previous.Options.Select(option => option.OptionKey).SequenceEqual(
            next.Options.Select(option => option.OptionKey), StringComparer.Ordinal);

    private static bool HasSameAnswerConstraints(SurveyFieldConstraints? previous, SurveyFieldConstraints? next)
    {
        if (!HasPresentationSettings(previous) && !HasPresentationSettings(next))
        {
            return previous == next;
        }

        return WithoutPresentationSettings(previous) == WithoutPresentationSettings(next);

        static bool HasPresentationSettings(SurveyFieldConstraints? constraints) =>
            constraints is { ChoiceOrderVersion: not null } or { LabelTranslations: not null } or { Section: not null };

        static SurveyFieldConstraints WithoutPresentationSettings(SurveyFieldConstraints? constraints) =>
            constraints is null ? new SurveyFieldConstraints() : constraints with { ChoiceOrderVersion = null, LabelTranslations = null, Section = null };
    }

    public SurveyField ToSurveyField() =>
        new(FieldKey, Label, FieldType, IsRequired,
            SurveySchemaSnapshot.ReadPart<SurveyOption[]>(OptionsJson),
            ConstraintsJson is null ? null : SurveySchemaSnapshot.ReadPart<SurveyFieldConstraints>(ConstraintsJson));
}
