import assert from 'node:assert/strict';

export const projects = Object.freeze(['chromium-mobile-viewport', 'webkit-mobile-viewport']);
const eventAgendaCase = 'reschedules an Event and reorders its presentation agenda';
const eventFirstUseCase = 'publishes an Event Survey, exports its results and closes reception through the first-use UI';
const scopedSurveyCase = 'authors standalone Project and Group surveys and manages Group history and archives';
const workspaceTemplateCase = 'selects a published Workspace template and opens an independent draft';

export const suites = Object.freeze({
  authoring: Object.freeze([
    'issues and revokes Workspace survey access through Tenant grant administration',
    'renders pinned public sections and distributes the authorized target QR',
    'publishes reviewed Event branching and submits both pinned respondent paths with a revocable header',
    eventAgendaCase,
    'authors and publishes all seven Workspace survey question types',
    workspaceTemplateCase,
    'creates independent Workspace drafts from the standard template version',
    scopedSurveyCase,
    eventFirstUseCase,
  ]),
  public: Object.freeze([
    'guest program and direct survey resolve to the same form and commit an answer',
    'guest keeps an unconfirmed answer safe when replay succeeds',
    'guest keeps an unconfirmed answer safe when replay expires',
  ]),
  protected: Object.freeze([
    'feedback clears an old answer and rereads the current visibility on reconnect',
  ]),
  'cross-tenant': Object.freeze([
    'authors and publishes a generic survey and Event common survey through the shared editor',
  ]),
  'workspace-survey': Object.freeze([
    'publishes and runs a Workspace Survey through the public response and CSV lifecycle',
    'follows published conditional Workspace Survey routes and drops abandoned answers',
    'reviews and revokes a published Workspace Survey header image',
    'preserves independent Workspace edits, resolves competing changes and rechecks publication',
  ]),
});

export const profiles = Object.freeze({
  basic: Object.freeze(['authoring', 'public', 'protected']),
  'cross-tenant': Object.freeze(['cross-tenant']),
  'workspace-survey': Object.freeze(['workspace-survey']),
});

const profileScopes = Object.freeze({
  basic: 'AQ_BASIC_BROWSER_SYNTHETIC',
  'cross-tenant': 'AQ_CROSS_TENANT_BROWSER_SYNTHETIC',
  'workspace-survey': 'AQ_WORKSPACE_SURVEY_BROWSER_SYNTHETIC',
});

export function suitesForProfile(profile) {
  assert.ok(Object.hasOwn(profiles, profile), 'Unknown AQ browser profile');
  return profiles[profile];
}

export function scopeForProfile(profile) {
  suitesForProfile(profile);
  return profileScopes[profile];
}

export function requiredCases(suite) {
  assert.ok(Object.hasOwn(suites, suite), 'Unknown basic AQ suite');
  return suites[suite].flatMap(title => projects.map(project => ({ suite, title, project })));
}

export function verifyPlaywrightReport(suite, report) {
  assert.ok(Array.isArray(report.errors) && report.errors.length === 0, 'Unexpected runner errors');
  const expected = requiredCases(suite);
  const seen = [];
  function walk(group) {
    for (const spec of group.specs ?? []) {
      for (const test of spec.tests ?? []) {
        assert.equal(test.expectedStatus, 'passed', 'Unexpected test expectation');
        assert.equal(test.status, 'expected', 'Unexpected test disposition');
        assert.equal(test.results.length, 1, 'Missing execution or retry');
        assert.equal(test.results[0].status, 'passed', 'Nonpassing browser execution');
        assert.equal(test.results[0].retry, 0, 'Browser retry is not acceptance evidence');
        seen.push({ suite, title: spec.title, project: test.projectName });
      }
    }
    for (const child of group.suites ?? []) walk(child);
  }
  for (const group of report.suites ?? []) walk(group);
  const keys = cases => cases.map(x => JSON.stringify(x)).sort();
  assert.deepEqual(keys(seen), keys(expected), 'Selected cases are missing, duplicated, or unexpected');
  assert.equal(report.stats.expected, expected.length);
  for (const key of ['skipped', 'unexpected', 'flaky']) assert.equal(report.stats[key], 0);
  return expected;
}


// Only checked-in case/project identities, fixed status values and bounded
// source coordinates, checked-in checkpoints and a bounded HTTP status may leave the private report.
const failureStatuses = Object.freeze(['failed', 'timedOut', 'interrupted', 'skipped', 'missing', 'invalid-result']);
const workspaceSaveStages = Object.freeze([
  'workspace-first-save', 'workspace-second-save', 'workspace-reorder-save',
]);
const workspaceRecoveryCheckpoints = Object.freeze(workspaceSaveStages.flatMap(stage =>
  [stage + '-reset-await-editor', stage + '-reset-readback']));
const suiteCheckpoints = Object.freeze({
  'workspace-survey': [
    'authenticate', 'create-workspace', 'grant-operator', 'open-forms', 'create-survey',
    'save-metadata', 'workspace-metadata-command', 'workspace-metadata-confirm',
    'author-questions', 'save-appearance', 'distribute', 'submit-public', 'view-results', 'view-date-filtered-results',
    'request-export', 'generate-export', 'issue-export-grant', 'receive-export-content', 'save-export-download', 'close-reception', 'archive-workspace-form', 'restore-workspace-form',
    'workspace-archive-review', 'workspace-archive-command', 'workspace-archive-confirm',
    'workspace-archive-summary', 'workspace-restore-command', 'workspace-restore-confirm',
    'publish-branch-version', 'complete-long-branch', 'prepare-same-browser-tab', 'suppress-duplicate-from-open-tab',
    'change-path-and-complete-short-branch', 'compare-workspace-question-versions',
    'review-header-draft', 'publish-header', 'render-header', 'revoke-header',
    'collaboration-invite', 'collaboration-grant', 'collaboration-create', 'collaboration-independent',
    'collaboration-competition', 'collaboration-publication', 'collaboration-reconnect', 'collaboration-revocation',
  ],
  authoring: [
    'first-use-authenticate', 'first-use-invitation', 'first-use-workspace', 'first-use-project',
    'first-use-grants', 'first-use-event', 'first-use-survey', 'first-use-publish', 'first-use-presentation',
  ],
});

const crossTenantCheckpoints = Object.freeze([
  ...workspaceRecoveryCheckpoints,
  'authenticate', 'workspace-draft', 'workspace-first-save', 'workspace-second-save', 'workspace-reorder-save',
  'workspace-editor-reset', 'workspace-reopen', 'workspace-sections', 'workspace-publish',
  'event-draft', 'event-draft-route-ready', 'event-draft-reception-configure', 'event-draft-reception-confirm',
  'event-draft-create-ready', 'event-draft-create-command', 'event-draft-create-receipt', 'event-draft-edit-questions',
  'event-draft-save-command', 'event-draft-save-receipt', 'foreign-denials', 'event-publish', 'campaign-target',
  'campaign-create-command',
  'campaign-create-receipt', 'campaign-wrong-parent', 'presentation-participants-open',
  'presentation-participants-save', 'presentation-participants-reopen', 'presentation-participants-remove',
  'presentation-participants-verify-removal', 'presentation-draft',
  'managed-survey-archive', 'managed-survey-restore', 'group-survey-create-from-event', 'group-survey-archive', 'group-survey-restore',
]);

const eventFirstUseCheckpoints = Object.freeze([
  'event-first-use-login', 'event-first-use-tenant-join', 'event-first-use-workspace',
  'event-first-use-project', 'event-first-use-grants', 'event-first-use-event-editing',
  'event-first-use-survey-authoring', 'event-first-use-distribution', 'event-first-use-response',
  'event-first-use-results', 'event-csv-receipt', 'event-csv-status',
  'event-csv-grant', 'event-csv-content', 'event-csv-browser-save',
  'event-first-use-close', 'event-first-use-revocation',
  'event-first-use-revoke-command', 'event-first-use-revoke-denial',
  'event-first-use-archive', 'event-first-use-archive-command', 'event-first-use-archived-link',
  'event-first-use-restore', 'event-first-use-restore-command', 'event-first-use-restored-link',
]);

const eventAgendaCheckpoints = Object.freeze([
  'agenda-seed', 'agenda-open', 'agenda-event-dates', 'agenda-presentation-dates', 'agenda-reload',
  'agenda-presentation-detail', 'agenda-participants', 'agenda-catalogue-search', 'agenda-catalogue-search-command',
  'agenda-catalogue-create', 'agenda-catalogue-create-command',
]);

const workspaceGrantCase = 'issues and revokes Workspace survey access through Tenant grant administration';
const workspaceGrantCheckpoints = Object.freeze([
  'workspace-grant-login', 'workspace-grant-create-workspace', 'workspace-grant-initial-denial',
  'workspace-grant-issue', 'workspace-grant-issue-reconnect', 'workspace-grant-catalogue-access',
  'workspace-grant-revoke', 'workspace-grant-revoke-reconnect', 'workspace-grant-revoked-denial',
]);
const workspaceTemplateCheckpoints = Object.freeze([
  'template-seed', 'template-workspace-apply', 'template-workspace-duplicate',
  'template-event-apply', 'template-personal-management',
]);

function isKnownCheckpoint(suite, title, checkpoint) {
  if (suite === 'cross-tenant') return crossTenantCheckpoints.includes(checkpoint);
  const known = suiteCheckpoints[suite]?.includes(checkpoint) ?? false;
  if (suite !== 'authoring') return known;
  if (title === workspaceGrantCase) return workspaceGrantCheckpoints.includes(checkpoint);
  if (title === workspaceTemplateCase) return workspaceTemplateCheckpoints.includes(checkpoint);
  if (title === eventAgendaCase) return eventAgendaCheckpoints.includes(checkpoint);
  if (title === scopedSurveyCase)
    return ['standalone-project-survey-create', 'group-survey-create-from-forms-home', 'standalone-group-survey-lifecycle'].includes(checkpoint);
  return title === eventFirstUseCase && (known || eventFirstUseCheckpoints.includes(checkpoint));
}

function isWorkspaceDraftHttpStatus(suite, checkpoint, status) {
  return suite === 'cross-tenant' && checkpoint === 'workspace-draft' &&
    Number.isInteger(status) && status >= 200 && status <= 599 && status !== 201;
}

function recoveryStage(suite, checkpoint) {
  if (suite !== 'cross-tenant' || !workspaceRecoveryCheckpoints.includes(checkpoint)) return undefined;
  return workspaceSaveStages.find(stage => checkpoint.startsWith(stage + '-reset-'));
}

function recoveryHttpStatus(annotations, suite, checkpoint, route) {
  const stage = recoveryStage(suite, checkpoint);
  if (!stage || !Array.isArray(annotations)) return undefined;
  const observed = annotations.findLast(annotation =>
    annotation?.type === 'aq-workspace-recovery-' + route + '-http-status' &&
    typeof annotation.description === 'string' && annotation.description.startsWith(stage + ':'))?.description;
  const status = typeof observed === 'string' ? observed.slice(stage.length + 1) : '';
  return /^[2-5]\d{2}$/.test(status) ? Number(status) : undefined;
}

function isRecoveryHttpStatus(suite, checkpoint, status) {
  return recoveryStage(suite, checkpoint) !== undefined &&
    Number.isInteger(status) && status >= 200 && status <= 599;
}

const failureFiles = Object.freeze({
  authoring: 'survey-authoring.spec.ts',
  'cross-tenant': 'survey-authoring.spec.ts',
  public: 'public-survey.spec.ts',
  protected: 'protected-feedback.spec.ts',
  'workspace-survey': 'workspace-survey.spec.ts',
});

function boundedLine(value) {
  return Number.isInteger(value) && value >= 1 && value <= 10000 ? value : null;
}

function sourceLine(error, suite) {
  const file = failureFiles[suite];
  const location = error?.location;
  if (typeof location?.file === 'string' &&
      (location.file === file || location.file.endsWith('/' + file))) {
    const line = boundedLine(location.line);
    if (line !== null) return line;
  }
  if (typeof error?.stack !== 'string') return null;
  for (const frame of error.stack.slice(0, 32768).split('\n')) {
    // Do not expose any portion of the stack or path. Only extract the
    // numeric line on the checked-in AQ test source.
    const match = /(?:^|[/\\])(survey-authoring|public-survey|protected-feedback|workspace-survey)\.spec\.ts:(\d{1,5}):\d+(?:\)|\s|$)/.exec(frame);
    if (match && match[1] + '.spec.ts' === file) return boundedLine(Number(match[2]));
  }
  return null;
}

export function browserFailureSummary(suite, report) {
  const expected = requiredCases(suite);
  if (!report || !Array.isArray(report.suites)) return { suite, reason: 'report-unavailable', failures: [] };
  const seen = [];
  function walk(group) {
    for (const spec of group.specs ?? []) {
      for (const test of spec.tests ?? []) seen.push({ title: spec.title, test });
    }
    for (const child of group.suites ?? []) walk(child);
  }
  for (const group of report.suites) walk(group);
  const failures = [];
  for (const item of expected) {
    const matches = seen.filter(row => row.title === item.title && row.test.projectName === item.project);
    if (matches.length !== 1) {
      failures.push({ title: item.title, project: item.project, status: matches.length === 0 ? 'missing' : 'invalid-result' });
      continue;
    }
    const test = matches[0].test;
    const result = test.results?.[0];
    if (test.expectedStatus === 'passed' && test.status === 'expected' &&
        test.results?.length === 1 && result?.status === 'passed' && result.retry === 0) continue;
    const status = failureStatuses.includes(result?.status) ? result.status : 'invalid-result';
    const line = sourceLine(result?.errors?.[0] ?? result?.error, suite);
    const annotations = result?.annotations;
    const checkpoint = Array.isArray(annotations) ? annotations.findLast(annotation =>
      annotation?.type === 'aq-journey-checkpoint')?.description : undefined;
    const observedStatus = Array.isArray(annotations) ? annotations.findLast(annotation =>
      annotation?.type === 'aq-workspace-draft-http-status')?.description : undefined;
    const httpStatus = typeof observedStatus === 'string' && /^[2-5]\d{2}$/.test(observedStatus)
      ? Number(observedStatus) : null;
    const catalogueHttpStatus = recoveryHttpStatus(annotations, suite, checkpoint, 'catalogue');
    const draftHttpStatus = recoveryHttpStatus(annotations, suite, checkpoint, 'draft');
    failures.push({ title: item.title, project: item.project, status,
      ...(catalogueHttpStatus === undefined ? {} : { catalogueHttpStatus }),
      ...(draftHttpStatus === undefined ? {} : { draftHttpStatus }),
      ...(line === null ? {} : { line }),
      ...(isKnownCheckpoint(suite, item.title, checkpoint) ? { checkpoint } : {}),
      ...(isWorkspaceDraftHttpStatus(suite, checkpoint, httpStatus) ? { httpStatus } : {}) });
  }
  return { suite, reason: report.errors?.length ? 'runner-error' : 'case-failure', failures };
}

// The host treats private result JSON as untrusted and reconstructs every
// field before it emits diagnostic output. This does not qualify a run.
export function validatedBrowserFailureSummary(value, profile) {
  if (!value || !suitesForProfile(profile).includes(value.suite) ||
      !['report-unavailable', 'runner-error', 'case-failure'].includes(value.reason) ||
      !Array.isArray(value.failures)) return null;
  const expected = requiredCases(value.suite);
  if (value.failures.length > expected.length) return null;
  const failures = [];
  for (const item of value.failures) {
    const match = expected.find(row => row.title === item?.title && row.project === item?.project);
    if (!match || !failureStatuses.includes(item.status) ||
        failures.some(row => row.title === match.title && row.project === match.project) ||
        (item.line !== undefined && boundedLine(item.line) === null) ||
        (item.checkpoint !== undefined && !isKnownCheckpoint(value.suite, match.title, item.checkpoint)) ||
        (item.httpStatus !== undefined && !isWorkspaceDraftHttpStatus(value.suite, item.checkpoint, item.httpStatus)) ||
        (item.catalogueHttpStatus !== undefined && !isRecoveryHttpStatus(value.suite, item.checkpoint, item.catalogueHttpStatus)) ||
        (item.draftHttpStatus !== undefined && !isRecoveryHttpStatus(value.suite, item.checkpoint, item.draftHttpStatus))) return null;
    failures.push({ title: match.title, project: match.project, status: item.status,
      ...(item.line === undefined ? {} : { line: item.line }),
      ...(item.checkpoint === undefined ? {} : { checkpoint: item.checkpoint }),
      ...(item.httpStatus === undefined ? {} : { httpStatus: item.httpStatus }),
      ...(item.catalogueHttpStatus === undefined ? {} : { catalogueHttpStatus: item.catalogueHttpStatus }),
      ...(item.draftHttpStatus === undefined ? {} : { draftHttpStatus: item.draftHttpStatus }) });
  }
  return { suite: value.suite, reason: value.reason, failures };
}

export function verifyBrowserReceipt(receipt, profile = 'basic') {
  assert.equal(receipt.schemaVersion, 1);
  assert.equal(receipt.scope, scopeForProfile(profile));
  assert.equal(receipt.qualification, 'BOUNDED_PASS');
  assert.equal(receipt.release, 'RELEASE_NO_GO');
  assert.deepEqual(receipt.cases, suitesForProfile(profile).flatMap(requiredCases));
  return receipt.cases.length;
}

export function selectSyntheticProject(projects, workspaceId, title = 'Browser Smoke Project') {
  assert.ok(Array.isArray(projects), 'Unexpected project list contract');
  const matching = projects.filter(project => project.title === title
    && project.workspaceId === workspaceId);
  assert.equal(matching.length, 1, 'Expected exactly one scoped synthetic project');
  assert.match(matching[0].id, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i);
  return matching[0].id;
}
