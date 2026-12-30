// Reviewed against the pinned owner map and write identities in data.mjs.
// A category describes the role of the site. It confers no caller permissions.
const policies = new Map();
const coordinate = 'VALID_TRANSACTION_COORDINATION';
const audit = 'VALID_AUDIT_WRITE';
const ownership = 'INCORRECT_OWNER_ASSIGNMENT';
const legacy = 'LEGACY_CROSS_MODULE_WRITE';
const infrastructure = 'VALID_INFRASTRUCTURE_WRITE';
const pg = 'PostgreSql/';
const noOutbox = 'No direct staging identified here. Inspect enclosing command and interceptors.';
function record(file, lines, category, coordinator, api, authorization, transaction, concurrency,
  auditEffects, test, remediation, outbox = noOutbox) {
  for (const site of lines.split(' ')) {
    const [line, method] = site.split(':');
    const id = file + '.cs:' + line;
    if (policies.has(id)) throw Error('Duplicate write decision ' + id);
    policies.set(id, {
      method, category, coordinator, api, authorization, transaction, concurrency,
      auditEffects, outbox, test: 'tests/Coglatas.Tests/' + test + '.cs', remediation,
    });
  }
}

record('DbAuditLogger', '152:LogSecurityAsync', audit,
  'DbAuditLogger.LogSecurityAsync and calling operation', null,
  'Trusted security event source, current tenant and actor if present. No business grant.',
  'Stage security event and audit, caller owns save. Check action-specific rethrow policy.',
  'Preserve attribution and event multiplicity on retries.', 'SecurityEvent plus LogAsync',
  'Audit/DbAuditLoggerPrivacyTests', 'Keep a scoped IAM security-event sink behind the audit adapter.');

record('AdminRepository', '91:AddInviteAsync', coordinate, 'AdminService:289-344',
  'AdminController:69,84', 'IsSystemAdminAsync, validate each invitation before staging',
  'Single or bulk invitation plus audit in caller SaveChangesAsync.',
  'Exercise concurrent duplicate addresses, redemption and revocation.', 'InviteCreated or BulkInviteCreated',
  pg + 'AdminBulkInviteUnitOfWorkPostgreSqlTests', 'Keep Auth issuance behind an admin command.');
record('AdminRepository', '131:AddSettingAsync', ownership, 'AdminService:393-434',
  'AdminController:105', 'IsSystemAdminAsync, global setting key scope',
  'Stage changed setting and audit before save.', 'Check concurrent first insert and stale updates.',
  'SystemSettingChanged', 'Admin/AdminServiceTests', 'Give settings policy to administration. Persistence stores it.');

record('AnnouncementDistributionStore', '244:StageFrozenCohortMarker', audit,
  'AnnouncementDistributionStore.CommitPublicationAsync:173-222', 'AnnouncementsController:27,79 and scheduler',
  'Revalidate publisher scope and audience. Hold empty published cohort fixed.',
  'PostgreSQL own or join transaction across publication, marker and durable targets. Own rollback only.',
  'Race changes to audience against publication.', 'FrozenCohortAuditAction even with zero recipients',
  pg + 'AnnouncementDraftWorkflowPostgreSqlTests', 'Preserve marker as publication state with explicit Audit retention.',
  'Check publication callback and notification flush in same transaction.');

record('AppDbContext', '511:EnsureProjectExecutionScopeDefaults', infrastructure,
  'AppDbContext.SaveChanges and SaveChangesAsync', null, 'Parent Project creation authority. Reject missing creator/owner.',
  'Default scope for new Project inside parent save.', 'No duplicate default if already staged.',
  'Verify parent creation audit', pg + 'TaskExecutionSourcePolicyTransactionPostgreSqlTests',
  'Project owns default policy. Preserve save hook until all creator paths are qualified.');
record('AppDbContext',
  '665:EnsureLegacyUnclassifiedOperationalTaskWorkflowCompatibility 680:EnsureLegacyUnclassifiedOperationalTaskWorkflowCompatibility',
  legacy, 'AppDbContext:641-690', null,
  'Require authorized parent Project creation. Legacy compatibility only.',
  'Legacy operational Project plus missing workflow and six stages in parent save.',
  'Race with explicit provisioning and reject duplicate or partial templates.', 'Verify parent audit independently',
  pg + 'TaskV1PostgreSqlAcceptanceTests',
  'Route legacy default provisioning through a Task-owned operation. Keep activation and compatibility distinct.');

record('AuditPackageExportService', '224:QueueAsync 225:QueueAsync', coordinate,
  'AuditPackageExportService.QueueAsync:120-240', 'AuditPackageExportsController:32',
  'CapabilityKeys.AuditExport plus artifact-version access',
  'File placeholder, job and audit in one SaveChangesAsync. Byte production is later.',
  'Race identical queued requests, limits and retries.', 'AuditPackageExportQueued',
  'Audit/AuditPackageExportServiceTests', 'Reserve through Files and Tenant export ports in one unit of work.');
record('DbArtifactReportRefinementService', '175:RefineAsync', coordinate,
  'DbArtifactReportRefinementService.RefineAsync:82-209', 'ArtifactReportsController:42',
  'Project and artifact context, current scope snapshot, authorized sources',
  'Version, attachment, activity and audit in final save. Test storage cleanup separately.',
  'Change source permissions between materialization and final snapshot.', 'LogAsync at 185',
  'Artifacts/ArtifactReportRefinementCommitGuardTests', 'Expose Project activity recording under refinement coordinator.');
record('EfAqPublicSurveyStore', '212:SubmitAsync 523:PersistSubmission', audit,
  'EfAqPublicSurveyStore.SubmitAsync:179-247', 'AqPublicSurveyController:136',
  'Public-code target, response capacity, identity and eligibility under locks',
  'PostgreSQL transaction for submission, receipt, audit and invalidation when applicable.',
  'Advisory key lock, duplicate receipt, expiry and capacity races.',
  'AqPublicReceiptExpiredKeyReused (212) or AqPublicSurveySubmitted (523)',
  'Aq/AqPublicSurveyHostedPostgreSqlTests', 'Retain synchronous audit in Forms receipt transaction.',
  'InvalidateAsync at 225. Verify durable effects by target type.');

record('IntegrationRepository', '65:AddApiTokenAsync', coordinate, 'IntegrationService:300-358',
  'TenantIntegrationsController:60', 'RequireFeatureAndTenantAdminAsync(FeatureKeys.ApiAccess)',
  'Issue token and audit in one save.', 'Test revocation and scope loss before response.',
  'ApiTokenCreated', 'Integrations/IntegrationServiceTests',
  'Require Auth issuance contract and tenant-scoped integration coordinator.');
record('MessagingRepository', '1074:AddAttachmentAsync', coordinate,
  'ConversationService:594-731', 'ConversationsController:57,63',
  'Posting authority, conversation scope, safety guard and attachment availability',
  'Attachment, link and message staged before message idempotency commit. Verify byte compensation.',
  'Retry duplicate message and revoke upload before save.', 'MessageAttachmentAdded',
  pg + 'MessageCanonicalAttachmentPostgreSqlTests', 'Require Files reservation and Messaging commit coordinator.',
  'Trace message effects through messageIdempotency.CommitAsync and failed delivery.');

record('OrganizationRepositories', '128:AddAsync 133:AddMemberAsync 138:RemoveMemberAsync', ownership,
  'GroupService:32-74,190-263', 'GroupsController:17,62,74',
  'CanCreateGroup or CanManageGroup, scoped target user',
  'Group and initial membership or member change and audit in caller save.',
  'Race removal, role updates and revocation.', 'GroupCreated, GroupMemberAdded or GroupMemberRemoved',
  'Groups/GroupServiceUpdateValidationTests.PostgreSql', 'Attribute GroupRepository to Group within mixed file.');
record('OrganizationRepositories', '258:AddAsync 263:AddMemberAsync 268:RemoveMemberAsync', ownership,
  'ChannelService:40-79,165-219', 'ChannelsController:17,48,54',
  'CanManageGroup on creation, CanManageChannel on membership',
  'Channel with initial member or member change plus audit in caller save.',
  'Race account suspension and channel removal.', 'ChannelCreated, ChannelMemberAdded or ChannelMemberRemoved',
  pg + 'LegacyChannelLifecyclePersistencePostgreSqlTests', 'Attribute ChannelRepository to Messaging within mixed file.');
record('OrganizationRepositories', '274:AddPostAsync 279:AddThreadAsync', ownership,
  'ChannelService:238-252,342-357', 'ChannelsController:67,98', 'CanPostToChannel on current parent',
  'Post or thread staged then saved by ChannelService.', 'Race post deletion or membership loss.',
  'No audit call apparent between stage and save', pg + 'LegacyChannelPostMutationPersistencePostgreSqlTests',
  'Keep post and thread persistence with Messaging.');

record('ProjectActivationWorkflowStore', '33:AddDefinitionAsync 41:AddStageAsync', coordinate,
  'ProjectActivationService.ActivateInsideTransactionAsync → ProjectActivationTaskWorkflow:211-215 → ProjectActivationUnitOfWork.ExecuteActivationAsync',
  'ProjectActivationController:15',
  'Active account, tenant and Workspace memberships, Project scope, CanManageProject. Verify the final authority locks and session deadline.',
  'Serializable, no ambient transaction, one save and commit. On failure roll back and clear tracker.',
  'Expected version, rival activation, revocation before commit and uncertain commit.',
  'ProjectActivated', pg + 'Wpc02DProjectActivationPostgreSqlTests',
  'Keep Task template contract inside Project activation, no asynchronous handoff.',
  'Project General and ProjectChangedAsync. Require all-or-none invalidation, workflow and audit.');

const taskWorkflow = 'Expose a Task-owned modification port. Keep Project version and Task effects atomic.';
function task(sites, coordinator, api, authorization, concurrency, test) {
  record('ProjectRepository', sites, legacy, coordinator, api, authorization,
    'IProjectRepository stages Task state. Preserve caller unit of work and stale-command rejection.',
    concurrency, 'Check caller-specific Task audit and denial path', test, taskWorkflow,
    'Verify Task, Project and notification invalidations for each caller, including retry and rollback.');
}
task('653:AddTaskAsync', 'CanonicalTaskCreateService:145, ProjectService:733, TaskSubresourceService:171',
  'ProjectTaskCreateController:38 and ProjectsController:89,174', 'Project creation rights for Tasks, parent eligibility',
  'Race create claim, duplicate task and stale parent.', 'Projects/CanonicalTaskCreateServiceTests');
task('701:AddCollaboratorAsync 746:RemoveCollaborator', 'TaskCommandService:460,480 and ProjectService:2238-2242',
  'ProjectsController:139,142', 'Task collaborator management and eligible user',
  'Concurrent roster reconciliation and stale version.', 'Projects/TaskCommandServiceTests');
task('705:AddAssignmentAsync 725:RemoveAssignment', 'ProjectService:843-1061', 'ProjectsController:224,230',
  'CanAssignTask and matching Task member', 'Concurrent assignment removal and reassignment.',
  pg + 'TaskV1CoreConcurrencyPostgreSqlTests');
task('710:AddDependencyAsync 730:RemoveDependency', 'ProjectService:1151-1403', 'ProjectsController:239,244',
  'CanViewProject and CanManageGanttDependenciesAsync', 'Race inverse edges, stale version and Project graph update.',
  pg + 'TaskV1Pr06GanttPostgreSqlTests');
task('734:AddWatchStateAsync', 'TaskCommandService:660,1249, ProjectService:734,2390, creation commands',
  'ProjectsController:166 and creation routes', 'Task visibility, actor and creation path eligibility',
  'Unique user watch and concurrent unwatch.', pg + 'TaskV1WatchBackfillPostgreSqlTests');
task('735:AddChecklistItemAsync 748:RemoveChecklistItem', 'TaskSubresourceService:181-204',
  'ProjectsController:186,190', 'EditableTaskAsync and item belongs to Task', 'Check item version and ordering limit.',
  'Projects/TaskSubresourceServiceTests');
task('736:AddTaskCommentAsync', 'TaskSubresourceService:240-253', 'ProjectsController:197',
  'VisibleTaskAsync, CanCommentOnTarget and safety guard', 'Recheck visibility and mentions on retry.',
  'Projects/TaskSubresourceServiceTests');
task('737:AddTaskLabelAsync', 'TaskSubresourceService:339-345', 'ProjectsController:208',
  'ManagedProjectAsync', 'Race duplicate normalized labels.', pg + 'TaskV1LabelMigrationPostgreSqlTests');
task('738:AddWorkItemLabelAsync 749:RemoveWorkItemLabel', 'TaskSubresourceService:417-458',
  'ProjectsController:216,218', 'EditableTaskAsync and same Project label', 'Version, archive and retry conflicts.',
  'Projects/TaskSubresourceServiceTests');

record('ResearchPlanRepository', '49:AddPlanAsync 55:AddRevisionAsync 61:AddStepsAsync', ownership,
  'ResearchPlanService.ReplaceAsync:71-183', 'ResearchPlanController:28', 'ManagedTaskAsync',
  'SaveTaskCommandAsync for plan, revision, steps, Task version, audit and invalidation.',
  'ExpectedVersion and unique revision under concurrent replacement.', 'LogAsync at 160',
  pg + 'ResearchPlanPostgreSqlTests', 'Attribute adapter to Planning. Keep Task coordination explicit.',
  'TaskChangedAsync at 176');
record('StudentRecordExportGrantRepository', '90:AddAsync', 'UNRESOLVED',
  'StudentRecordService.RequestCoreAsync, InExportTransactionAsync', 'StudentRecordsController:30',
  'Reason, field-level decision and AuthorizeRestrictedStudentRecordAsync',
  'Independent request, locked authority and a single save for grant and metadata, then transaction commit.',
  'Revoke between issue, build and download. Inject failed allow-audit persistence.',
  'Allow audit staged before save. Verify disposal, failure and cancellation in PostgreSQL.',
  pg + 'RestrictedExportAuditPostgreSqlTests',
  'Review Student as semantic grant owner. Require durable evidence with grant before accepting handoff.');
record('TaskDeadlineDigestRepository', '1088:RestartFailedAsync', audit,
  'AdminService:33-56 → TaskDeadlineDigestRepository:1017-1109', 'AdminController:135',
  'IsSystemAdminAsync plus explicit tenant and job key',
  'Relational transaction for restart, attempt and audit. Check fallback separately.',
  'PostgreSQL FOR UPDATE, failed status, no active attempt.', 'TaskDeadlineDigestRestarted',
  pg + 'TaskV1Pr07CDeadlineDigestPostgreSqlTests', 'Keep Audit staging synchronous with Task restart.');
record('TaskExecutionInterventionRepository', '18:AddActivityAsync', coordinate,
  'TaskExecutionInterventions:75-112,130-185', 'TaskExecutionController:84,98', 'ManagedTaskAsync and run association',
  'SaveTaskCommandAsync for intervention, activity, audit and Task changes.',
  'Run and Task version updates, stale save and competing successor.', 'LogAsync at 98,167',
  'Projects/TaskExecutionInterventionServiceTests', 'Expose Project activity append to Task intervention.',
  'TaskChangedAsync at 110,183');
record('TaskExecutionScopeRepository', '48:AddProjectScopeAsync', coordinate,
  'TaskExecutionScopeService:52-116', 'TaskExecutionController:32',
  'ManagedProjectAsync and CanUseProjectItemRulesAsync',
  'SaveTaskCommandAsync for Project scope, policy, audit and invalidation.',
  'ExpectedVersion zero for first insert. Race default scope provisioning.', 'LogAsync at 102',
  pg + 'TaskExecutionSourcePolicyTransactionPostgreSqlTests', 'Give Project scope update a Project-owned command.',
  'ProjectChangedAsync at 110');

export function writePolicy(location) {
  const policy = policies.get(location.split('/').at(-1));
  if (!policy) throw Error('Unreviewed write ' + location);
  return policy;
}
