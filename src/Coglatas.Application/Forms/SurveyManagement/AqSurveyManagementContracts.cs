using System.Linq.Expressions;
using System.Text.Json.Serialization;
using Coglatas.Application.Common;
using Coglatas.Application.SurveyFeedback;
using Coglatas.Domain.Common;
using Coglatas.Domain.Entities;

namespace Coglatas.Application.Forms.SurveyManagement;

public interface IAqSurveyManagementStore
{
    Task<T?> FindAsync<T>(Expression<Func<T, bool>> predicate, CancellationToken cancellationToken)
        where T : Entity, ITenantEntity;

    Task<IReadOnlyList<T>> PageAsync<T>(
        Expression<Func<T, bool>> predicate, Guid? after, int take, CancellationToken cancellationToken)
        where T : Entity, ITenantEntity;

    Task<IReadOnlyList<Presentation>> PagePresentationsByStartAsync(
        Expression<Func<Presentation, bool>> predicate, Guid? after, int take, CancellationToken cancellationToken);

    Task<IReadOnlyList<SurveyTemplate>> PageTemplatesByTitleAsync(
        Expression<Func<SurveyTemplate, bool>> predicate, Guid? after, int take, bool descending,
        CancellationToken cancellationToken);

    Task<bool> HasVisibleFormAsync(Guid formId, Expression<Func<FormDefinition, bool>> visibility,
        CancellationToken cancellationToken);
    Task<bool> HasRestrictedSurveyLinkAsync(Guid tenantId, Guid actor, Guid eventId, Guid? presentationId,
        bool teacher, bool administrator, CancellationToken cancellationToken);
    Task<IReadOnlyList<Guid>> ReadLinkedPresentationIdsAsync(Guid formId, CancellationToken cancellationToken);
    Task<IReadOnlyList<Guid>> ReadVisibleTargetIdsAsync(Guid eventId, Guid[] targetIds,
        Expression<Func<FormDefinition, bool>> visibility, CancellationToken cancellationToken);
    Task<IReadOnlyList<SurveyCampaign>> PageVisibleCampaignsAsync(Guid eventId,
        Expression<Func<FormDefinition, bool>> visibility, Guid? after, int take, CancellationToken cancellationToken);
    Task<IReadOnlyList<FormDefinition>> PageWorkspaceFormsAsync(
        Expression<Func<FormDefinition, bool>> predicate, Guid? after, int take, string? sort, string? reception,
        DateTimeOffset now, CancellationToken cancellationToken);

    Task<IReadOnlyDictionary<Guid, DateTimeOffset>> ReadWorkspaceFormLastEditsAsync(
        Guid[] formIds, CancellationToken cancellationToken);

    Task<IReadOnlyList<AqWorkspaceCataloguePublication>> ReadWorkspacePublicationStatesAsync(
        Guid[] formIds, DateTimeOffset now, CancellationToken cancellationToken);

    Task<IReadOnlyDictionary<Guid, long>> ReadWorkspaceSubmittedResponseCountsAsync(
        Guid workspaceId, Guid[] formIds, CancellationToken cancellationToken);

    Task<bool> AnyAsync<T>(Expression<Func<T, bool>> predicate, CancellationToken cancellationToken)
        where T : Entity, ITenantEntity;

    Task<PublishedSurveySchema?> FindLinearPublicationWithFieldsAsync(Guid targetId, Guid publicationId, CancellationToken cancellationToken);
    Task<SurveyTestPublicationBinding?> FindCurrentTestPublicationAsync(Guid targetId, CancellationToken cancellationToken);
    Task<IReadOnlyList<AuditLog>> PageFormHistoryAsync(Guid formId, string[] formActions,
        string[] publicationActions, Guid? after, int take, CancellationToken cancellationToken);

    Task<IReadOnlyList<AqEventHistoryAudit>> PageEventManagementHistoryAsync(Guid eventId, AqEventHistoryActions actions,
        Expression<Func<FormDefinition, bool>> visibility, Guid? after, int take, CancellationToken cancellationToken);

    Task<FormVersion?> FindCommonVersionAsync(Guid formId, Guid versionId, CancellationToken cancellationToken);
    Task<TargetQuestionSetVersion?> FindPublishedAdditionalVersionAsync(Guid targetId, Guid versionId,
        CancellationToken cancellationToken, bool includePrepared = false);
    Task<long> LatestArchivedDraftRevisionAsync(Guid ownerId, bool forTarget, CancellationToken cancellationToken);
    Task<IReadOnlyList<TargetQuestionSetVersion>> PagePublishedAdditionalVersionsAsync(
        Guid targetId, Guid? after, int take, CancellationToken cancellationToken, bool includePrepared = false);
    Task<int?> ReadLatestAdditionalVersionNumberAsync(Guid targetId, CancellationToken cancellationToken);
    Task<IReadOnlyList<AqBranchReviewSnapshotSummary>> PageBranchReviewSnapshotsAsync(
        Guid formId, Guid? after, int take, CancellationToken cancellationToken);
    Task<IReadOnlySet<Guid>> ReadSchemasWithQuestionsAsync(Guid[] schemaIds, CancellationToken cancellationToken);
    Task<IReadOnlyList<AqEventCapacityCounters>> ReadEventCapacityAsync(Guid eventId, CancellationToken cancellationToken);
    Task<AqEventFeedbackCountSnapshot> ReadEventFeedbackCountsAsync(Guid eventId, Guid projectId, CancellationToken cancellationToken);
    Task<AqEventAssignmentCounts> ReadEventAssignmentCountsAsync(Guid eventId, Guid projectId, Guid workspaceId, CancellationToken cancellationToken);
    Task<long> CountEventOpenModerationReportsAsync(Guid eventId, Guid projectId, CancellationToken cancellationToken);
    void Add<T>(T entity) where T : Entity, ITenantEntity;
    void Remove<T>(T entity) where T : Entity, ITenantEntity;
    Task FlushAsync(CancellationToken cancellationToken);
    Task RevokeEventPublicCodesAsync(Guid eventId, DateTimeOffset revokedAt, CancellationToken cancellationToken);
    Task CloseFormCampaignDistributionAsync(Guid formId, DateTimeOffset closedAt, CancellationToken cancellationToken);
    Task<Result<T>> WriteAsync<T>(Func<CancellationToken, Task<Result<T>>> command, CancellationToken cancellationToken);
}

public sealed record AqManagementPage<T>(IReadOnlyList<T> Items, string? NextCursor);
public sealed record AqPresentationSchedule(string Title, DateTimeOffset StartAt, DateTimeOffset EndAt, string? Venue);
public sealed record AqPresentationCreateRequest(AqPresentationSchedule? Schedule);
public sealed record AqPresentationUpdateRequest(long ExpectedVersionNo, AqPresentationSchedule? Schedule);
public sealed record AqPresentationSummary(Guid Id, Guid EventId, string Title, DateTimeOffset StartAt, DateTimeOffset EndAt, string? Venue);
public sealed record AqManagedPresentation(AqPresentationSummary Presentation, long VersionNo);
public sealed record AqParticipantAssignment(string Role, Guid PersonRef);
public sealed record AqPendingPresenter(string PendingRosterRef);
public sealed record AqParticipantUpdateRequest(
    long ExpectedVersionNo, IReadOnlyList<AqParticipantAssignment>? Assignments, IReadOnlyList<AqPendingPresenter>? PendingPresenters);
public sealed record AqParticipantSettings(
    long VersionNo, IReadOnlyList<AqParticipantAssignment> Assignments, IReadOnlyList<AqPendingPresenter> PendingPresenters);

public sealed record AqSettingsUpdateRequest(
    long ExpectedVersionNo, DateTimeOffset? StartAt, DateTimeOffset? EndAt, string? TimeZone,
    bool? ReceptionStopped, bool? ResultsStopped, string? NameMode, bool? AccountBindingAllowed,
    bool? ProgramPublished, IReadOnlyList<string>? PublicFields, IReadOnlyList<AqProgramTargetSelection>? ProgramTargets,
    ManualFeedbackInvitationPolicy? InvitationPolicy = null);
public sealed record AqProgramTargetSelection(Guid PresentationId, Guid TargetId);
public sealed record AqEventSettings(
    DateTimeOffset StartAt, DateTimeOffset EndAt, string TimeZone, bool ReceptionStopped,
    bool ResultsStopped, string NameMode, bool AccountBindingAllowed, bool ProgramPublished,
    IReadOnlyList<string> PublicFields, IReadOnlyList<AqProgramTargetSelection> ProgramTargets,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] FeedbackInvitationPolicySettings? InvitationPolicy);
public sealed record AqEventPublication(Guid Id, Guid ProjectId, string Status);
public sealed record AqManagedEventSettings(AqEventSettings Settings, long VersionNo);
public sealed record AqProgramReadiness(long ExpectedVersionNo, bool Ready, IReadOnlyList<AqProgramReadinessIssue> Issues);
public sealed record AqProgramReadinessIssue(string Code, bool Blocking, Guid? PresentationId = null, string? PresentationTitle = null);
public sealed record AqPresentationResultsUpdateRequest(long ExpectedVersionNo, bool? ResultsStopped);
public sealed record AqPresentationResultsSettings(bool ResultsStopped, bool EffectiveResultsStopped, long VersionNo);

public sealed record AqFormOwnerRequest(string ScopeType, Guid ScopeId);
public sealed record AqEventFormCatalogue(IReadOnlyList<AqFormSummary> Items, string? NextCursor,
    IReadOnlyList<AqFormOwnerRequest> CreateOwners,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] AqFormSummary? SelectedForm = null);
public sealed record AqFormCopySource(Guid FormId, Guid VersionId);
public sealed record AqCreateFormRequest(AqFormOwnerRequest? Owner, string Purpose, string Title, string? Description,
    AqFormCopySource? CopyFrom = null, string? StandardTemplateVersion = null, AqTemplateUseRequest? Template = null,
    bool SkipDefaultTemplate = false, Guid? CreationIntentId = null);
public sealed record AqUpdateWorkspaceSurveyMetadataRequest(
    string ExpectedTitle, string? ExpectedDescription, string Title, string? Description, long? ExpectedVersionNo = null,
    AqWorkspaceConfirmationMessageChange? Confirmation = null,
    AqWorkspaceContentSettingsChange? ContentSettings = null);
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record AqWorkspaceConfirmationMessageChange(
    [property: JsonRequired] string? ExpectedMessage, [property: JsonRequired] string? Message);
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record AqWorkspaceContentSettingsChange(
    [property: JsonRequired] WorkspaceSurveyContentSettings? Expected,
    [property: JsonRequired] WorkspaceSurveyContentSettings? Settings);
public sealed record AqFormCreated(Guid Id, string State, long VersionNo);
public sealed record AqWorkspaceSurveyAccess(bool CanOpenCatalogue,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool CanManageWorkspaceTemplates = false,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool CanManageTenantTemplates = false,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool OnlyOwnAuthoring = false,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? DefaultTemplateMode = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] bool? DefaultTemplateAvailable = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool CanSkipDefaultTemplate = false);
public sealed record AqWorkspaceCataloguePublication(Guid FormId, bool HasActivePublicCode, WorkspaceSurveyReceptionState Reception);
public sealed record AqProjectEventCreationAccess(bool CanCreateEvent);
public sealed record AqFormSummary(Guid Id, string Title, string Purpose, string State, long VersionNo,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] bool? CanPublishFirstVersion = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] bool? CanReadHistory = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Description = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] bool? CanEditPublishedMetadata = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] bool? CreatedByCurrentActor = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] DateTimeOffset? CreatedAtUtc = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? WorkspacePublicationState = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] bool? CanReadWorkspaceResponses = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] DateTimeOffset? LastEditedAtUtc = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] long? WorkspaceSubmittedResponseCount = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? ConfirmationMessage = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] WorkspaceSurveyContentSettings? ContentSettings = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? LifecycleRevision = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool CanManageOwnPublication = false,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool CanChangeWorkspaceSharing = false);
public sealed record AqFormField(
    string FieldKey, string Label, string Type, bool Required,
    IReadOnlyList<SurveyOption>? Options, SurveyFieldConstraints? Constraints);
public sealed record AqFieldCompatibility(string PreviousFieldKey, string FieldKey);
public sealed record AqPublishQuestionVersionRequest(
    long ExpectedVersionNo, string Action, IReadOnlyList<AqFormField>? Fields,
    string? ChangeReason, IReadOnlyList<AqFieldCompatibility>? Compatibility, long? ExpectedDraftRevision = null,
    bool AcceptIncompatiblePublication = false);
public sealed record AqVersionSummary(Guid Id, string State, long VersionNo);
public sealed record AqVersionDetail(
    Guid Id, string State, long VersionNo, IReadOnlyList<AqFormField> Fields,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? ChangeReason = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<AqFieldCompatibility>? Compatibility = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] WorkspaceSurveyLocalizedContent? ContentLocalization = null);

public sealed record AqCreateCampaignRequest(Guid FormDefinitionId, Guid? PolicyRef);
public sealed record AqUpdateCampaignRequest(long ExpectedVersionNo, bool? Enabled, bool? Published,
    AqRetentionPolicyRequest? Retention, AqResponseCapacityChange? ResponseCapacity = null);
public sealed record AqRetentionPolicyRequest(Guid PolicyRef, string Reason);
public sealed record AqResponseCapacityChange([property: JsonRequired] long? Limit);
public sealed record AqResponseCapacitySettings(long? Limit, bool HistoryReconciled,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? CumulativeAcceptedCount = null);
public sealed record AqCampaignSummary(
    Guid Id, Guid EventId, Guid FormDefinitionId, long VersionNo, bool Enabled, bool Published, Guid? RetentionPolicyRef,
    AqResponseCapacitySettings? ResponseCapacity = null);
public sealed record AqTargetSettings(bool Enabled, bool ResultsStopped, DateTimeOffset? StartAt, DateTimeOffset? EndAt,
    bool ReceptionStopped = false, bool RequiresConfirmation = false);
public sealed record AqCreateTargetRequest(Guid PresentationId, Guid CommonVersionId, AqTargetSettings? Settings,
    string? PublicDescriptionMarkdown = null, string? PublicThemePreset = null);
public sealed record AqUpdateTargetRequest(
    long ExpectedVersionNo, bool? Enabled, bool? ResultsStopped,
    System.Text.Json.JsonElement StartAt, System.Text.Json.JsonElement EndAt, Guid? CommonVersionId = null,
    AqResponseCapacityChange? ResponseCapacity = null, bool? ReceptionStopped = null, bool? RequiresConfirmation = null,
    bool AcceptIncompatiblePublication = false);
public sealed record AqPinnedTargetAppearance(long TargetVersionNo, AqPinnedTargetTheme? Theme,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] Guid? HeaderImageRef = null);
public sealed record AqPinnedTargetTheme(string Background, string Text, string ActionBackground,
    string ActionText, string Font, string Radius, string Spacing);

public sealed record AqTargetSummary(
    Guid Id, Guid CampaignId, Guid PresentationId, Guid CommonVersionId, long VersionNo,
    AqTargetSettings Settings, DateTimeOffset? EffectiveStartsAt, DateTimeOffset? EffectiveEndsAt,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? SurveyEntryRef = null,
    AqResponseCapacitySettings? ResponseCapacity = null);
