// A proposal overlay on modules.json. Keys are declarations, not path ownership overrides.
const shared = {
  announcement: 'IAnnouncementRepository AnnouncementTargetUser AnnouncementPriority AnnouncementDraftStatus',
  artifact: 'IArtifactEvidenceRepository IArtifactRepository ArtifactClaimSupportStatus ArtifactClaimReviewStatus ArtifactEvidenceSourceKind ArtifactEvidenceSourceClassification ArtifactEvidenceVerificationStatus ArtifactType ArtifactStatus',
  audit: 'IAuditLogger AuditLogEntry AuditLog AuditFindingSeverity AuditFindingTriageStatus AuditFindingWorkflowStatus AuditFindingReviewDecision',
  auth: 'IUserRepository IInviteRepository ISessionRepository IPasswordHasher ITokenHasher UserStatus InvitationMode',
  iam: 'ICapabilityGrantRepository ICurrentUser AuthorizationRoles SystemRole CapabilityScopeType SecurityEvent SecurityEventType SecurityEventSeverity',
  tenant: 'ICurrentTenant ICurrentTenantAccessor ITenantResolver TenantResolutionResult ITenantPlanRepository ITenantRepository ITenantExportRepository TenantUsageSnapshot IQuotaService TenantResolutionStrategy TenantStatus TenantUserRole TenantUserStatus TenantExportType PlanStatus SubscriptionStatus TenancyOptions CurrentTenantService',
  group: 'IGroupRepository GroupRole GroupType GroupStatus',
  workspace: 'IWorkspaceRepository WorkspaceStatus WorkspaceRole',
  task: 'ITaskCommandUnitOfWork TaskCommandSaveOutcome TaskCommandSaveResult ITaskExecutionScopeRepository TaskExecutionScopeOrigin TaskExecutionProvider TaskExecutionRunStatus TaskExecutionMajorState TaskExecutionRunLifecycle TaskItemStatus TaskPriority WorkItemKind TaskStageCategory TaskReviewStatus TaskAssignmentRole TaskDependencyType TaskActivityLogReadModel TaskListReadRow TaskDetailSummaryReadRow TaskDeadlineDigestJobStatus TaskDeadlineDigestAttemptTrigger TaskDeadlineDigestAttemptStatus',
  project: 'IProjectRepository IProjectKanbanRepository ProjectKanbanDefinitionReadModel ProjectKanbanStageReadModel ProjectKanbanTaskReadModel ProjectKanbanReadModel ProjectStatus ProjectRole MilestoneStatus ProjectKanbanSwimlane ProjectVisibility ProjectActivationState',
  planning: 'IPlanningRepository',
  messaging: 'IDefaultConversationStore IMessageFollowUpCommitCoordinator MessageFollowUpCommitResult IMessageFollowUpRepository IMessageIdempotencyCommitCoordinator MessageIdempotencyCommitResult IMessagingRepository ConversationInboxRepositoryResult WorkspaceChannelPostingSnapshot GroupParticipantSnapshot ConversationInboxPageDetails IChannelRepository ChannelType ChannelStatus ChannelRole ConversationType ConversationMemberRole ConversationVisibility ConversationDefaultKind',
  notification: 'INotificationService NotificationType',
  calendar: 'IEventRepository ProjectCalendarSourceItem EventStatus AttendanceStatus',
  files: 'IFileDownloadGrantRepository FileOwnerContext FileVersionRecord FileSharingActivityRecord IFileRepository IFileStorageService IFileUploadPolicy UploadCommitDisposition UploadSaveOutcome Attachment FileObject FileAccessGrant FileDownloadGrant FileSelectionSnapshot FileSelectionSnapshotItem FileScanResult FileSharingPolicy FileAccessGrantRecipientKind FileScanStatus FileObjectStatus AttachmentOwnerType',
  forms: 'IFormRepository FormScopeMember FormType FormStatus FormQuestionType FormPurpose SurveyFieldType FormSubmissionStatus PresentationParticipantRole SurveyNameMode SurveyAccountBinding SurveyProgramFields',
  feedback: 'FeedbackTargetType',
  integration: 'IIntegrationRepository IntegrationProvider IntegrationAccountStatus WebhookEndpointStatus',
  student: 'IStudentRecordExportGrantRepository IStudentRecordRepository SchoolRole',
  shell: 'IUiShellRepository PanelDefinition UserLayout CommandDefinition RadialMenuProfile RadialMenuItem DockArea RadialMenuScope LayoutScopeType CommandActionType CommandContextType RadialMenuDirection',
  outbox: 'OutboxEvent OutboxEventStatus',
  persistence: 'IdempotencyRecord IdempotencyRecordConfiguration',
  api: 'PagedResponse ApplicationErrorDetail',
};
const proposed = new Map();
for (const [owner, names] of Object.entries(shared)) {
  for (const name of names.split(' ')) {
    if (proposed.has(name)) throw Error('Duplicate proposal for ' + name);
    proposed.set(name, owner);
  }
}

const reasons = {
  Entity: 'Retain domain base locally. No storage dependency.',
  AuditableEntity: 'Retain domain audit conventions locally. No storage dependency.',
  SoftDeletableEntity: 'Retain domain deletion conventions locally. No storage dependency.',
  ITenantEntity: 'Retain domain marker locally. Tenant policy and persistence filters remain separate.',
  IUnitOfWork: 'Keep the common transaction port in Application. Consumer-specific semantics need review.',
  Result: 'One Application result carries legacy strings and structured failures. Retain local interpretation.',
  IClock: 'Compare TimeProvider with injected UTC and deterministic test behavior first.',
  MembershipStatus: 'Membership lifecycle spans scopes. Distinct transitions need owner confirmation.',
  IResearchPlanRepository: 'Research execution and planning storage have overlapping consumers.',
  ResearchPlanExecutionSnapshot: 'Confirm read model owner with research execution.',
  ResearchPlanStepStatus: 'Confirm state machine owner with research execution.',
  ICreateIdempotencyCoordinator: 'Keep shared transaction coordinator in process until atomicity and retry behavior are qualified.',
};

// Coordinate these entity-level proposals with the data review. Keep the baseline modelOwner.
const entityReview = new Map([
  ['Coglatas.Domain.Entities.SystemSetting', ['iam', 'IAM reviews system settings. Persistence keeps storage responsibility.']],
  ['Coglatas.Domain.Entities.ExportPackageGrant', ['student', 'Student controls sensitive export grants. Preserve tenant scope.']],
]);

export function route({name, path, currentOwner, kind, modelOwner, symbol}) {
  let owner = currentOwner;
  if (currentOwner === 'shared') owner = proposed.get(name);
  if (path.endsWith('/RealtimeContracts.cs') && /^(ITransactionalOutbox|IOutboxEventRepository|IOutboxReplayService|RealtimeOutboxDiagnostics)$/.test(name))
    owner = 'outbox';
  if (/\/Models\/(ApiEnvelope|ErrorResponse)\.cs$/.test(path)) owner = 'api';
  if (kind === 'event') owner = eventOwner(name);
  const reviewed = modelOwner && entityReview.get(symbol);
  if (modelOwner) owner = reviewed?.[0] ?? modelOwner;
  if (!owner) return {proposedOwner: null, decision: 'DEFER',
    reason: reasons[name] ?? 'No qualified provider. Require explicit review against declarations and consumers.'};
  const port = kind === 'interface' && /(Repository|Store|UnitOfWork|Coordinator|Hasher|StorageService)$/.test(name);
  const platform = ['api', 'iam', 'tenant', 'persistence', 'outbox', 'auth'].includes(owner);
  const decision = owner === currentOwner ? 'RETAIN' : port ? 'RELOCATE_TO_CONSUMER'
    : platform ? 'RELOCATE_TO_PLATFORM' : 'RELOCATE_TO_PROVIDER';
  return {proposedOwner: owner, decision, reason: reviewed ? reviewed[1] : port
    ? 'Keep the application port with the use case requiring it. Keep adapters in infrastructure.'
    : owner === currentOwner ? 'Retain declared source boundary pending consumer review.'
    : modelOwner ? 'Preserve the EF stewardship proposal. Keep tracked entities private.'
    : kind === 'event' ? 'Publisher defines payload semantics. Realtime retains envelope validation.'
    : 'Separate the named type by the lifecycle of its resource or service. Review mixed files before relocation.'};
}

// New names and schema versions require explicit publisher review.
const eventOwners = new Map([
  ['Messaging.MessageCreated.v1', 'messaging'],
  ['Messaging.MessageUpdated.v1', 'messaging'],
  ['Messaging.MessageDeleted.v1', 'messaging'],
  ['Messaging.ThreadChanged.v1', 'messaging'],
  ['Messaging.ConversationUnreadChanged.v1', 'messaging'],
  ['Notifications.NotificationCreated.v1', 'notification'],
  ['Notifications.NotificationReadStateChanged.v1', 'notification'],
  ['Projects.TaskChanged.v1', 'task'],
  ['Projects.TaskAssignmentChanged.v1', 'task'],
  ['Projects.TaskWorkflowChanged.v1', 'task'],
  ['Projects.TaskCommentChanged.v1', 'task'],
  ['Projects.ProjectChanged.v1', 'project'],
  ['Announcements.AnnouncementChanged.v1', 'announcement'],
  ['Files.FileChanged.v1', 'files'],
  ['Security.AuthorizationStateChanged.v1', 'iam'],
  ['Feedback.PresentationInvalidated.v1', 'feedback'],
  ['Forms.WorkspaceDraftInvalidated.v1', 'forms'],
  ['Forms.SurveyCatalogueInvalidated.v1', 'forms'],
]);

export function eventOwner(name) {
  return eventOwners.get(name);
}

// Count client-facing evidence independently of decisions about bounded contexts.
export function validateContracts(inventory, rows, modules) {
  const expected = new Map(inventory.map(item => [item.id, item]));
  if (expected.size !== inventory.length || rows.length !== inventory.length || !inventory.length)
    throw Error('Incomplete contract inventory');
  for (const row of rows) {
    const item = expected.get(row.id);
    if (!item || !modules.has(row.currentOwner) || row.currentOwner !== item.currentOwner)
      throw Error('Unknown or duplicate contract ' + row.id);
    const proposal = route(item);
    if (row.decision !== proposal.decision || row.proposedOwner !== proposal.proposedOwner ||
        (row.decision === 'DEFER' ? row.proposedOwner !== null : !modules.has(row.proposedOwner) ||
          row.proposedOwner === 'shared' || row.proposedOwner === 'kernel'))
      throw Error('Unjustified placement ' + row.id);
    expected.delete(row.id);
  }
}

export function validateKernel(row) {
  if (!['STANDARD_LIBRARY', 'PLATFORM', 'CONTRACT_ONLY', 'MODULE_LOCAL', 'REJECTED', 'DEFERRED', 'KERNEL'].includes(row.decision))
    throw Error('Unknown Kernel disposition');
  if (row.decision !== 'KERNEL') return;
  const contexts = row.acceptedIndependentContexts;
  if (!Array.isArray(contexts) || new Set(contexts).size < 2 ||
      !contexts.every(id => row.consumers.includes(id)) ||
      !Array.isArray(row.dependencies) || row.dependencies.some(id => id !== 'BCL') ||
      ![row.owner, row.parityTests, row.semanticReview, row.versionPolicy, row.benefitOverBcl]
        .every(value => typeof value === 'string' && value.trim()))
    throw Error('Kernel evidence incomplete');
}
