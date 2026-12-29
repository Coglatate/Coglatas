import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Explicit proposals by physical table, even where one source file defines several aggregates.
// No grant is inferred from a repository, method name or query filter.
const proposals = {
  workspace: 'workspaces workspace_members',
  group: 'groups group_members',
  tenant: 'tenants tenant_settings tenant_users plans subscriptions usage_records export_jobs export_package_grants',
  auth: 'api_tokens sessions users invites shared_registration_links',
  iam: 'capability_grants security_events',
  project: 'projects project_members project_execution_scopes milestones activity_logs comments',
  task: 'project_task_labels task_assignments task_checklist_items task_comments task_deadline_digest_attempts task_deadline_digest_jobs task_dependencies task_execution_runs task_execution_scope_overrides task_items task_migration_inventory task_workflow_definitions task_workflow_stages task_item_collaborators work_item_labels work_item_watch_states',
  projectide: 'security_evaluation_rule_results security_evaluation_runs',
  planning: 'research_plans research_plan_revisions research_plan_steps',
  forms: 'form_answers form_definitions form_field_definitions form_questions form_responses form_submissions form_submission_values form_versions internal_forms published_survey_schemas published_survey_schema_fields submission_idempotency survey_branch_review_snapshots survey_campaigns survey_common_branch_graph_versions survey_creation_intents survey_default_template_policies survey_event_appearances survey_reception_notice_sequences survey_program_entries survey_public_codes survey_published_headers survey_question_drafts survey_reception_notice_subscriptions survey_reception_stop_notice_intents survey_respondent_identities survey_targets survey_templates survey_template_instantiations survey_template_versions survey_test_publication_bindings survey_workspace_appearances target_question_set_versions workspace_survey_publications',
  feedback: 'answer_visibility_decisions event_feedback_settings feedback feedback_invitation_policies feedback_read_states feedback_report_cases feedback_viewer_grants presentation_feedback_settings shared_teacher_feedback survey_feedback_export_artifact_reservations survey_feedback_export_grants survey_feedback_export_requests survey_feedback_export_stored_grants teacher_private_notes',
  messaging: 'channels channel_members conversations conversation_members messages message_attachments message_follow_ups posts post_threads read_states',
  files: 'attachments file_access_grants file_download_grants file_folders file_folder_placements file_folder_root_states file_objects file_scan_results file_selection_snapshots file_selection_snapshot_items',
  notification: 'notifications notification_user_states',
  calendar: 'activity_events event_attendances presentations presentation_participants',
  audit: 'audit_finding_decisions audit_finding_history audit_finding_workflow_history audit_logs',
  integration: 'integration_accounts webhook_endpoints',
  announcement: 'announcements announcement_drafts announcement_reads',
  student: 'student_records',
  artifact: 'artifacts artifact_claims artifact_evidence artifact_findings artifact_report_citations artifact_report_documents artifact_report_sections artifact_versions',
  shell: 'command_definitions feature_modules panel_definitions radial_menu_items radial_menu_profiles user_layouts',
  outbox: 'outbox_events',
  persistence: 'idempotency_records system_settings',
};

const directory = process.argv[2];
const read = name => readFileSync(join(directory, name), 'utf8');
const rows = JSON.parse(read('ownership.json'));
const edges = read('backend.jsonl').trim().split('\n').map(line => JSON.parse(line));
const compilations = JSON.parse(read('compilations.json'));
assert.deepEqual(compilations.flatMap(c => c.errors), [], 'Review incomplete semantic reconstruction');
const context = compilations.flatMap(c => c.regexContext);
assert(context.some(path => path.endsWith('/RegexGenerator.g.cs')), 'Rebuild with the capture target and --no-incremental');
assert(context.every(path => path.startsWith('src/Coglatas.Application/obj/')));
assert(!edges.some(e => e.source.includes('/obj/') || e.target.includes('/obj/')));
const owners = new Map();
for (const [owner, tables] of Object.entries(proposals)) {
  for (const table of tables.split(' ')) {
    assert(!owners.has(table), table);
    owners.set(table, owner);
  }
}
const byEntity = new Map(rows.map(row => [row.entity, row]));
const byTable = new Map(rows.map(row => [row.table, row]));
assert.equal(byTable.size, rows.length, 'Review table sharing');
assert.deepEqual(new Set(byTable.keys()), new Set(owners.keys()), 'Review uncovered or obsolete table proposal');
for (const row of rows) {
  assert(!row.source.startsWith('unknown:'), row.table);
  assert(row.primaryKey?.length, row.table);
  row.proposedOwner = owners.get(row.table);
  row.proposedKeyOwner = row.proposedOwner;
  row.tenantReview = row.tenantId ? 'verify tenant filter and writer scope' : 'review global or inherited scope';
  row.references = [];
  row.stagedWrites = [];
  row.possibleMutations = [];
  for (const fk of row.foreignKeys) {
    assert(byTable.has(fk.principal), fk.principal);
    fk.proposedOwner = owners.get(fk.principal);
  }
}
const fields = new Map([['data', 'references'], ['write', 'stagedWrites'], ['mutation', 'possibleMutations']]);
for (const edge of edges) {
  assert.equal(edge.revision, rows[0].revision);
  const field = fields.get(edge.type);
  if (!field || edge.resolution !== 'resolved') continue;
  const entity = edge.evidence.slice(0, edge.evidence.lastIndexOf('.'));
  const row = byEntity.get(entity);
  if (row) row[field].push(edge.location);
}
assert(edges.some(e => e.type === 'assembly' && e.sourceAssembly === 'Coglatas.Infrastructure' && e.targetAssembly === 'Coglatas.UI.Core'));
assert(edges.some(e => e.type === 'call' && e.evidence.endsWith('CoreActionContracts.TryResolve')));
assert(edges.some(e => e.type === 'transaction' && e.source.endsWith('ProjectActivationUnitOfWork.cs')));
assert(edges.some(e => e.type === 'registration' && e.source.endsWith('DependencyInjection.cs')));
assert(!edges.some(e => e.type === 'event' && e.evidence.endsWith('FormDesignSnapshot.Publish')));
assert(edges.some(e => e.type === 'call' && e.evidence.endsWith('AqSurveyManagementService.PublishWorkspaceSurveyAsync')
  && e.target.endsWith('AqWorkspaceSurveyPublishing.cs')));
assert(edges.some(e => e.type === 'sql' && e.resolution === 'unresolved'));
assert(byTable.get('audit_logs').stagedWrites.some(location => location.includes('DbAuditLogger.cs')));
assert.equal(edges.filter(e => e.type === 'foreignKey').length, rows.flatMap(row => row.foreignKeys).length);
writeFileSync(join(directory, 'stewardship.json'), JSON.stringify(rows, null, 2) + '\n');
console.log(JSON.stringify({
  tables: rows.length,
  foreignKeysAcrossProposals: rows.flatMap(row => row.foreignKeys.filter(f => f.proposedOwner !== row.proposedOwner)).length,
  tablesWithObservedStaging: rows.filter(row => row.stagedWrites.length).length,
  tablesWithObservedReferences: rows.filter(row => row.references.length).length,
}));
