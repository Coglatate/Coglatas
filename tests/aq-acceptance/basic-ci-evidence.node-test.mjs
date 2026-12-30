import assert from 'node:assert/strict';
import test from 'node:test';
import { browserFailureSummary, validatedBrowserFailureSummary, projects, suites, requiredCases, selectSyntheticProject, suitesForProfile, verifyBrowserReceipt, verifyPlaywrightReport } from './basic-ci-evidence.mjs';
import { observeGroupLifecycleDialog } from './group-archive-observation.mjs';

function report(suite) {
  return {
    errors: [],
    suites: [{ specs: suites[suite].map(title => ({
      title,
      tests: projects.map(projectName => ({
        projectName, expectedStatus: 'passed', status: 'expected',
        results: [{ status: 'passed', retry: 0 }],
      })),
    })) }],
    stats: { expected: requiredCases(suite).length, skipped: 0, unexpected: 0, flaky: 0 },
  };
}

test('every named basic browser case must execute in both engines', () => {
  const cases = suitesForProfile('basic').flatMap(suite => verifyPlaywrightReport(suite, report(suite)));
  assert.equal(verifyBrowserReceipt({
    schemaVersion: 1, scope: 'AQ_BASIC_BROWSER_SYNTHETIC',
    qualification: 'BOUNDED_PASS', release: 'RELEASE_NO_GO', cases,
  }), 26);
});
test('rejects missing, duplicate, skipped, failed and retried cases', () => {
  for (const change of [
    r => r.suites[0].specs.pop(),
    r => r.suites[0].specs[0].tests.pop(),
    r => r.suites[0].specs[0].tests.push(r.suites[0].specs[0].tests[0]),
    r => { r.suites[0].specs[0].tests[0].results[0].status = 'skipped'; },
    r => { r.suites[0].specs[0].tests[0].results[0].status = 'failed'; },
    r => { r.suites[0].specs[0].tests[0].results[0].retry = 1; },
    r => { r.suites[0].specs[0].tests[0].expectedStatus = 'failed'; },
    r => { r.errors.push({ message: 'synthetic runner error' }); },
    r => { r.stats.flaky = 1; },
  ]) {
    const r = report('public');
    change(r);
    assert.throws(() => verifyPlaywrightReport('public', r));
  }
});
test('rejects receipt lacking a complete suite even if labeled pass', () => {
  assert.throws(() => verifyBrowserReceipt({
    schemaVersion: 1, scope: 'AQ_BASIC_BROWSER_SYNTHETIC',
    qualification: 'BOUNDED_PASS', release: 'RELEASE_NO_GO', cases: requiredCases('public'),
  }));
});

test('uses the actual project title and workspace identity from ProjectResponse', () => {
  const workspace = '00000000-0000-4000-8000-000000000001';
  const project = { id: '00000000-0000-4000-8000-000000000002', workspaceId: workspace, title: 'Browser Smoke Project' };
  const other = { ...project, id: '00000000-0000-4000-8000-000000000003', workspaceId: '00000000-0000-4000-8000-000000000004' };
  assert.equal(selectSyntheticProject([other, project], workspace), project.id);
  assert.throws(() => selectSyntheticProject([other], workspace));
  assert.throws(() => selectSyntheticProject([project, project], workspace));
  assert.throws(() => selectSyntheticProject([{ ...project, title: undefined, name: project.title }], workspace));
  assert.throws(() => selectSyntheticProject([{ ...project, id: 'invalid' }], workspace));
});

test('requires the distinct cross-Tenant case in both engines and rejects basic evidence substitution', () => {
  const cases = verifyPlaywrightReport('cross-tenant', report('cross-tenant'));
  const receipt = { schemaVersion: 1, scope: 'AQ_CROSS_TENANT_BROWSER_SYNTHETIC',
    qualification: 'BOUNDED_PASS', release: 'RELEASE_NO_GO', cases };
  assert.equal(verifyBrowserReceipt(receipt, 'cross-tenant'), 2);
  assert.throws(() => verifyBrowserReceipt(receipt, 'basic'));
  assert.throws(() => verifyBrowserReceipt({ ...receipt, cases: requiredCases('public') }, 'cross-tenant'));
  assert.throws(() => verifyBrowserReceipt({ ...receipt, cases: cases.slice(0, 1) }, 'cross-tenant'));
  assert.throws(() => suitesForProfile('unknown'));
});

test('requires Workspace Survey lifecycle, branching, header and collaboration evidence from both engines', () => {
  const cases = verifyPlaywrightReport('workspace-survey', report('workspace-survey'));
  const receipt = { schemaVersion: 1, scope: 'AQ_WORKSPACE_SURVEY_BROWSER_SYNTHETIC',
    qualification: 'BOUNDED_PASS', release: 'RELEASE_NO_GO', cases };
  assert.equal(verifyBrowserReceipt(receipt, 'workspace-survey'), 8);
  assert.throws(() => verifyBrowserReceipt({ ...receipt, cases: cases.slice(0, 2) }, 'workspace-survey'));
  assert.throws(() => verifyBrowserReceipt(receipt, 'cross-tenant'));
});


test('reports only bounded known case, engine, status and test-source line on failure', () => {
  const r = report('authoring');
  const item = r.suites[0].specs[0];
  item.tests[0].status = 'unexpected';
  item.tests[0].results[0] = {
    status: 'timedOut', retry: 0,
    errors: [{ message: 'PRIVATE_VALUE', stack: 'Error: PRIVATE_VALUE\n    at /repo/tests/aq-acceptance/survey-authoring.spec.ts:321:9' }],
  };
  const summary = browserFailureSummary('authoring', r);
  assert.deepEqual(summary, { suite: 'authoring', reason: 'case-failure', failures: [
    { title: item.title, project: projects[0], status: 'timedOut', line: 321 },
  ] });
  assert.deepEqual(validatedBrowserFailureSummary(summary, 'basic'), summary);
  assert.ok(!JSON.stringify(summary).includes('PRIVATE_VALUE'));
  assert.equal(validatedBrowserFailureSummary(summary, 'cross-tenant'), null);
  assert.equal(validatedBrowserFailureSummary({
    ...summary, failures: [{ ...summary.failures[0], title: 'PRIVATE_VALUE' }],
  }, 'basic'), null);
  assert.equal(validatedBrowserFailureSummary({
    ...summary, failures: [{ ...summary.failures[0], line: 10001 }],
  }, 'basic'), null);
});

test('diagnoses missing reports and runner failures without accepting them', () => {
  const missing = browserFailureSummary('cross-tenant', null);
  assert.deepEqual(missing, { suite: 'cross-tenant', reason: 'report-unavailable', failures: [] });
  const r = report('cross-tenant');
  r.errors.push({ message: 'PRIVATE_RUNNER_OUTPUT' });
  r.suites = [];
  const summary = browserFailureSummary('cross-tenant', r);
  assert.equal(summary.reason, 'runner-error');
  assert.equal(summary.failures.length, 2);
  assert.ok(summary.failures.every(item => item.status === 'missing'));
  assert.ok(!JSON.stringify(summary).includes('PRIVATE_RUNNER_OUTPUT'));
  assert.throws(() => verifyPlaywrightReport('cross-tenant', r));
});

test('publishes a fixed cross-Tenant timeout checkpoint without exposing report contents', () => {
  const r = report('cross-tenant');
  const item = r.suites[0].specs[0];
  item.tests[0].status = 'unexpected';
  const result = { status: 'timedOut', retry: 0, errors: [{ message: 'PRIVATE_ERROR' }], annotations: [
    { type: 'other', description: 'PRIVATE_OTHER' },
    { type: 'aq-journey-checkpoint', description: 'authenticate' },
    { type: 'aq-journey-checkpoint', description: 'event-draft-save-receipt', extra: 'PRIVATE_EXTRA' },
  ] };
  item.tests[0].results[0] = result;
  const summary = browserFailureSummary('cross-tenant', r);
  assert.deepEqual(summary.failures, [{
    title: item.title, project: projects[0], status: 'timedOut', checkpoint: 'event-draft-save-receipt',
  }]);
  assert.deepEqual(validatedBrowserFailureSummary(summary, 'cross-tenant'), summary);
  result.annotations.at(-1).description = 'PRIVATE_VALUE';
  assert.equal(browserFailureSummary('cross-tenant', r).failures[0].checkpoint, undefined);
  summary.failures[0].checkpoint = 'PRIVATE_VALUE';
  assert.equal(validatedBrowserFailureSummary(summary, 'cross-tenant'), null);
});

test('retains only bounded archive focus observations on cross-tenant failures', () => {
  const r = report('cross-tenant');
  const item = r.suites[0].specs[0];
  item.tests[0].status = 'unexpected';
  const observation = { type: 'aq-journey-checkpoint', description: '', extra: 'PRIVATE' };
  item.tests[0].results[0] = { status: 'failed', retry: 0, annotations: [observation] };
  for (const state of ['missing', 'ambiguous', 'disabled', 'focused', 'unfocused', 'unavailable']) {
    const checkpoint = 'group-survey-archive-focus-' + state;
    observation.description = checkpoint;
    const summary = browserFailureSummary('cross-tenant', r);
    assert.deepEqual(summary.failures, [{ title: item.title, project: projects[0], status: 'failed', checkpoint }]);
    assert.deepEqual(validatedBrowserFailureSummary(summary, 'cross-tenant'), summary);
  }
  observation.description = 'group-survey-archive-focus-PRIVATE';
  assert.equal(browserFailureSummary('cross-tenant', r).failures[0].checkpoint, undefined);
});

test('retains only fixed Group restore focus observations', () => {
  const r = report('cross-tenant');
  const item = r.suites[0].specs[0];
  item.tests[0].status = 'unexpected';
  const observation = { type: 'aq-journey-checkpoint', description: '', extra: 'PRIVATE' };
  item.tests[0].results[0] = { status: 'failed', retry: 0, annotations: [observation] };
  for (const state of ["missing","ambiguous","disabled","focused","archive-summary","dialog","document","other","unavailable"]) {
    const checkpoint = 'group-survey-restore-focus-' + state;
    observation.description = checkpoint;
    const summary = browserFailureSummary('cross-tenant', r);
    assert.deepEqual(summary.failures, [{ title: item.title, project: projects[0], status: 'failed', checkpoint }]);
    assert.deepEqual(validatedBrowserFailureSummary(summary, 'cross-tenant'), summary);
    summary.failures[0].checkpoint += '-PRIVATE';
    assert.equal(validatedBrowserFailureSummary(summary, 'cross-tenant'), null);
  }
  observation.description = 'group-survey-restore-focus-PRIVATE';
  assert.equal(browserFailureSummary('cross-tenant', r).failures[0].checkpoint, undefined);
});

test('reports only fixed Group archive dialog phases on cross-tenant failures', () => {
  const r = report('cross-tenant');
  const item = r.suites[0].specs[0];
  item.tests[0].status = 'unexpected';
  const annotation = { type: 'aq-journey-checkpoint', description: '', extra: 'PRIVATE' };
  item.tests[0].results[0] = { status: 'failed', retry: 0, annotations: [annotation] };
  for (const phase of [
    'dialog-open', 'cancel-focus', 'confirm-focus', 'confirm-focus-closed',
    'confirm-focus-inside', 'confirm-focus-outside', 'confirm-focus-unavailable', 'receipt',
  ]) {
    const checkpoint = 'group-survey-archive-' + phase;
    annotation.description = checkpoint;
    const summary = browserFailureSummary('cross-tenant', r);
    assert.deepEqual(summary.failures, [{ title: item.title, project: projects[0], status: 'failed', checkpoint }]);
    assert.deepEqual(validatedBrowserFailureSummary(summary, 'cross-tenant'), summary);
  }
  annotation.description = 'group-survey-archive-dialog-PRIVATE';
  assert.equal(browserFailureSummary('cross-tenant', r).failures[0].checkpoint, undefined);
});

test('does not substitute an Archive button for an unavailable focused Restore button', () => {
  const unrelated = { matches: () => false };
  const outsideLifecycle = { matches: () => true, closest: () => null };
  for (const activeElement of [null, unrelated, outsideLifecycle]) {
    assert.equal(observeGroupLifecycleDialog('restore', { activeElement }), null);
  }
});

for (const action of ['archive', 'restore']) {
  test(`observes the selected Group ${action} action and preserves a transient named dialog`, () => assertGroupDialogObservation(action));
}

function assertGroupDialogObservation(action) {
  const heading = { nodeName: 'H3' };
  const headingAdded = { type: 'childList', addedNodes: [heading], removedNodes: [] };
  const headingRemoved = { type: 'childList', addedNodes: [], removedNodes: [heading] };
  const opened = { type: 'attributes', oldValue: null };
  const closed = { type: 'attributes', oldValue: '' };
  for (const phase of ['untrusted', 'no-dialog', 'transient', 'detached']) {
    let listener, disconnected = false, showingHeading = false;
    let pending = [];
    const button = {
      addEventListener(type, callback, options) {
        assert.equal(type, 'click');
        assert.deepEqual(options, { capture: true, passive: true });
        listener = callback;
      },
      removeEventListener(type, callback, capture) {
        assert.equal(type, 'click');
        assert.equal(callback, listener);
        assert.equal(capture, true);
        listener = undefined;
      },
    };
    const dialog = {
      open: false, isConnected: true,
      querySelector: () => showingHeading ? heading : null,
    };
    const host = { querySelector: selector => {
      if (!selector.startsWith(':scope > button')) return dialog;
      assert.equal(action, 'archive', 'Restore must observe the focused nested button');
      return button;
    } };
    button.matches = selector => selector === 'details[open] li > button[aria-haspopup="dialog"]';
    button.closest = selector => selector === 'app-aq-project-form-lifecycle' ? host : null;
    const root = {
      querySelectorAll: () => [host],
      activeElement: button,
      defaultView: { MutationObserver: class {
        observe(target, options) {
          assert.equal(target, dialog);
          assert.deepEqual(options.attributeFilter, ['open']);
          assert.equal(options.attributeOldValue, true);
        }
        takeRecords() { return pending.splice(0); }
        disconnect() { disconnected = true; }
      } },
    };
    const observation = observeGroupLifecycleDialog(action, root);
    pending = [headingAdded, opened, closed, headingRemoved]; // Before the trusted click.
    listener({ isTrusted: phase !== 'untrusted' });
    if (phase === 'transient') pending = [headingAdded, opened, closed, headingRemoved];
    if (phase === 'detached') {
      pending = [headingAdded, opened];
      showingHeading = true;
      dialog.open = true;
      dialog.isConnected = false;
    }
    assert.deepEqual(observation.finish(), {
      clickReceived: phase !== 'untrusted', dialogAppeared: phase === 'transient' || phase === 'detached',
      dialogClosed: phase === 'transient', dialogDetached: phase === 'detached',
    });
    assert.equal(disconnected, true);
    assert.equal(listener, undefined);
  }
}

for (const action of ['archive', 'restore']) {
  test(`publishes only finite first-attempt Group ${action} dialog failure evidence`, () => assertGroupDialogFailureEvidence(action));
}

function assertGroupDialogFailureEvidence(action) {
  const r = report('cross-tenant');
  const item = r.suites[0].specs[0];
  const result = item.tests[0].results[0];
  const phase = `group-survey-${action}-dialog-open`;
  const field = action + 'Activation';
  const other = action === 'archive' ? 'restore' : 'archive';
  const checkpoint = { type: 'aq-journey-checkpoint', description: phase };
  const activation = { clickReceived: true, dialogAppeared: true, dialogClosed: true, dialogDetached: false };
  const annotation = { type: `aq-group-${action}-observation`, description: JSON.stringify(activation) };
  Object.assign(result, { status: 'failed', annotations: [checkpoint, annotation] });
  item.tests[0].status = 'unexpected';
  const summary = () => browserFailureSummary('cross-tenant', r);
  const valid = summary();
  assert.deepEqual(valid.failures[0][field], activation);
  assert.deepEqual(validatedBrowserFailureSummary(valid, 'cross-tenant'), valid);
  assert.equal(validatedBrowserFailureSummary(valid, 'basic'), null);
  annotation.type = `aq-group-${other}-observation`;
  assert.equal(summary().failures[0][field], undefined);
  annotation.type = `aq-group-${action}-observation`;
  const forgedPhase = structuredClone(valid);
  forgedPhase.failures[0].checkpoint = `group-survey-${other}-dialog-open`;
  assert.equal(validatedBrowserFailureSummary(forgedPhase, 'cross-tenant'), null);

  for (const invalid of [{ ...activation, label: 'PRIVATE_TEXT' }, { ...activation, dialogClosed: 'true' },
    { ...activation, clickReceived: false }, { ...activation, dialogAppeared: false }]) {
    annotation.description = JSON.stringify(invalid);
    assert.equal(summary().failures[0][field], undefined);
    const forged = structuredClone(valid);
    forged.failures[0][field] = invalid;
    assert.equal(validatedBrowserFailureSummary(forged, 'cross-tenant'), null);
  }
  annotation.description = JSON.stringify(activation);
  for (const change of [{ retry: 1 }, { status: 'skipped' }]) {
    const original = { ...result };
    Object.assign(result, change);
    assert.equal(summary().failures[0][field], undefined);
    Object.assign(result, original);
  }
  checkpoint.description = action === 'archive' ? 'group-survey-archive-confirm-focus' : 'group-survey-restore';
  assert.equal(summary().failures[0][field], undefined);
  valid.failures[0].checkpoint = checkpoint.description;
  assert.equal(validatedBrowserFailureSummary(valid, 'cross-tenant'), null);
  checkpoint.description = phase;
  result.status = 'passed';
  item.tests[0].status = 'expected';
  assert.deepEqual(summary().failures, []);
}

test('accepts only fixed Workspace lifecycle and Event first-use diagnostics', () => {
  for (const [suite, profile, checkpoint, file] of [
    ['workspace-survey', 'workspace-survey', 'distribute', 'workspace-survey.spec.ts'],
    ...['request-export', 'generate-export', 'issue-export-grant', 'receive-export-content', 'save-export-download']
      .map(checkpoint => ['workspace-survey', 'workspace-survey', checkpoint, 'workspace-survey.spec.ts']),
    ...['workspace-metadata-settings-activate', 'workspace-metadata-settings-route', 'workspace-metadata-editor-open',
      'workspace-metadata-settings-route-expected-after-failure', 'workspace-metadata-settings-route-editor-default',
      'workspace-metadata-settings-route-editor-other-view', 'workspace-metadata-settings-route-other-page',
      'workspace-metadata-command', 'workspace-metadata-confirm', 'workspace-archive-summary',
      'workspace-archive-dialog', 'workspace-restore-command', 'workspace-restore-confirm']
      .map(checkpoint => ['workspace-survey', 'workspace-survey', checkpoint, 'workspace-survey.spec.ts']),
    ['authoring', 'basic', 'first-use-presentation', 'survey-authoring.spec.ts'],
  ]) {
    const r = report(suite);
    const item = r.suites[0].specs.at(-1);
    const failed = item.tests[0];
    failed.status = 'unexpected';
    failed.results[0] = {
      status: 'timedOut', retry: 0, errors: [{ stack: 'PRIVATE\n    at /tmp/' + file + ':91:5' }],
      annotations: [{ type: 'aq-journey-checkpoint', description: checkpoint }],
    };
    const summary = browserFailureSummary(suite, r);
    assert.deepEqual(summary.failures, [{
      title: item.title, project: projects[0], status: 'timedOut', line: 91, checkpoint,
    }]);
    assert.deepEqual(validatedBrowserFailureSummary(summary, profile), summary);
    failed.results[0].annotations[0].description = 'PRIVATE_CHECKPOINT';
    assert.equal(browserFailureSummary(suite, r).failures[0].checkpoint, undefined);
  }
});

test('reports only a bounded HTTP code for a failed cross-Tenant workspace draft command', () => {
  const r = report('cross-tenant');
  const item = r.suites[0].specs[0];
  item.tests[0].status = 'unexpected';
  const outcome = { type: 'aq-workspace-draft-http-status', description: '403', extra: 'PRIVATE_BODY' };
  item.tests[0].results[0] = { status: 'failed', retry: 0, annotations: [
    { type: 'aq-journey-checkpoint', description: 'workspace-draft' }, outcome,
  ] };
  const summary = browserFailureSummary('cross-tenant', r);
  assert.deepEqual(summary.failures, [{ title: item.title, project: projects[0], status: 'failed',
    checkpoint: 'workspace-draft', httpStatus: 403 }]);
  assert.deepEqual(validatedBrowserFailureSummary(summary, 'cross-tenant'), summary);
  outcome.description = '403 PRIVATE_BODY';
  assert.equal(browserFailureSummary('cross-tenant', r).failures[0].httpStatus, undefined);
  summary.failures[0].checkpoint = 'workspace-sections';
  assert.equal(validatedBrowserFailureSummary(summary, 'cross-tenant'), null);
});

test('retains an Event draft HTTP status only at the matching receipt checkpoint', () => {
  const r = report('cross-tenant');
  const item = r.suites[0].specs[0];
  item.tests[0].status = 'unexpected';
  const checkpoint = { type: 'aq-journey-checkpoint', description: 'event-draft-create-receipt' };
  const outcome = { type: 'aq-event-draft-http-status', description: '409', extra: 'PRIVATE_BODY' };
  item.tests[0].results[0] = { status: 'failed', retry: 0, annotations: [checkpoint, outcome] };
  const summary = browserFailureSummary('cross-tenant', r);
  assert.deepEqual(summary.failures, [{ title: item.title, project: projects[0], status: 'failed',
    checkpoint: 'event-draft-create-receipt', httpStatus: 409 }]);
  assert.deepEqual(validatedBrowserFailureSummary(summary, 'cross-tenant'), summary);
  checkpoint.description = 'event-draft-create-await-response';
  assert.equal(browserFailureSummary('cross-tenant', r).failures[0].httpStatus, undefined);
  summary.failures[0].checkpoint = checkpoint.description;
  assert.equal(validatedBrowserFailureSummary(summary, 'cross-tenant'), null);
});

test('distinguishes absence of an Event draft request from absence of its response', () => {
  const r = report('cross-tenant');
  const item = r.suites[0].specs[0];
  item.tests[0].status = 'unexpected';
  const checkpoint = { type: 'aq-journey-checkpoint', description: '', extra: 'PRIVATE_REQUEST' };
  item.tests[0].results[0] = { status: 'failed', retry: 0, annotations: [checkpoint] };
  for (const phase of ['event-draft-create-request-without-response', 'event-draft-create-request-not-observed']) {
    checkpoint.description = phase;
    const summary = browserFailureSummary('cross-tenant', r);
    assert.deepEqual(summary.failures, [{ title: item.title, project: projects[0], status: 'failed', checkpoint: phase }]);
    assert.deepEqual(validatedBrowserFailureSummary(summary, 'cross-tenant'), summary);

    checkpoint.description += ' PRIVATE_REQUEST';
    assert.equal(browserFailureSummary('cross-tenant', r).failures[0].checkpoint, undefined);
    summary.failures[0].checkpoint = checkpoint.description;
    assert.equal(validatedBrowserFailureSummary(summary, 'cross-tenant'), null);
  }
});

test('retains only bounded Event activation observations at the matching failure checkpoint', () => {
  const r = report('cross-tenant');
  const item = r.suites[0].specs[0];
  item.tests[0].status = 'unexpected';
  const activation = { keydown: true, click: false, focused: true, disabled: false, request: false };
  const checkpoint = { type: 'aq-journey-checkpoint', description: 'event-draft-create-request-not-observed' };
  const observation = { type: 'aq-event-create-observation', description: JSON.stringify(activation) };
  item.tests[0].results[0] = { status: 'failed', retry: 0, annotations: [checkpoint, observation] };
  const summary = browserFailureSummary('cross-tenant', r);
  assert.deepEqual(summary.failures[0].activation, activation);
  assert.deepEqual(validatedBrowserFailureSummary(summary, 'cross-tenant'), summary);
  observation.description = JSON.stringify({ ...activation, connected: false });
  const detached = browserFailureSummary('cross-tenant', r);
  assert.deepEqual(detached.failures[0].activation, { ...activation, connected: false });
  assert.deepEqual(validatedBrowserFailureSummary(detached, 'cross-tenant'), detached);
  observation.description = JSON.stringify({ ...activation, connected: 'PRIVATE_NODE' });
  assert.equal(browserFailureSummary('cross-tenant', r).failures[0].activation, undefined);
  detached.failures[0].activation.connected = 'PRIVATE_NODE';
  assert.equal(validatedBrowserFailureSummary(detached, 'cross-tenant'), null);

  const command = { commandObserved: true, commandButtonReplaced: true, commandFormReplaced: false,
    submit: false, invalid: true, titlePresent: true, titleValid: true, descriptionValid: false };
  const withCommand = { ...activation, connected: false, ...command };
  const observedSubmit = { ...withCommand, submit: true, invalid: false, submitPrevented: true };
  observation.description = JSON.stringify(observedSubmit);
  const submitSummary = browserFailureSummary('cross-tenant', r);
  assert.deepEqual(submitSummary.failures[0].activation, observedSubmit);
  assert.deepEqual(validatedBrowserFailureSummary(submitSummary, 'cross-tenant'), submitSummary);
  for (const invalid of [{ ...observedSubmit, submit: false }, { ...observedSubmit, submitPrevented: 'PRIVATE' }]) {
    observation.description = JSON.stringify(invalid);
    assert.equal(browserFailureSummary('cross-tenant', r).failures[0].activation, undefined);
    submitSummary.failures[0].activation = invalid;
    assert.equal(validatedBrowserFailureSummary(submitSummary, 'cross-tenant'), null);
  }

  observation.description = JSON.stringify(withCommand);
  const commandSummary = browserFailureSummary('cross-tenant', r);
  assert.deepEqual(commandSummary.failures[0].activation, withCommand);
  assert.deepEqual(validatedBrowserFailureSummary(commandSummary, 'cross-tenant'), commandSummary);
  observation.description = JSON.stringify({ ...activation, submit: true });
  assert.equal(browserFailureSummary('cross-tenant', r).failures[0].activation, undefined);
  observation.description = JSON.stringify({ ...withCommand, titlePresent: 'PRIVATE_FIELD' });
  assert.equal(browserFailureSummary('cross-tenant', r).failures[0].activation, undefined);

  observation.description = JSON.stringify({ ...activation, private: 'secret' });
  assert.equal(browserFailureSummary('cross-tenant', r).failures[0].activation, undefined);
  summary.failures[0].activation.private = 'secret';
  assert.equal(validatedBrowserFailureSummary(summary, 'cross-tenant'), null);
  delete summary.failures[0].activation.private;
  summary.failures[0].checkpoint = 'event-draft-create-receipt';
  assert.equal(validatedBrowserFailureSummary(summary, 'cross-tenant'), null);
});

test('reports an Event CSV checkpoint only for the first-use case', () => {
  const r = report('authoring');
  const item = r.suites[0].specs.find(spec => spec.title.startsWith('publishes an Event Survey'));
  const failure = { status: 'timedOut', retry: 0, annotations: [
    { type: 'aq-journey-checkpoint', description: 'event-csv-content', extra: 'PRIVATE_DOWNLOAD' },
  ] };
  item.tests[0].status = 'unexpected';
  item.tests[0].results[0] = failure;
  const summary = browserFailureSummary('authoring', r);
  assert.deepEqual(summary.failures, [{
    title: item.title, project: projects[0], status: 'timedOut', checkpoint: 'event-csv-content',
  }]);
  assert.deepEqual(validatedBrowserFailureSummary(summary, 'basic'), summary);

  const other = r.suites[0].specs[0];
  other.tests[0].status = 'unexpected';
  other.tests[0].results[0] = failure;
  assert.equal(browserFailureSummary('authoring', r).failures[0].checkpoint, undefined);
  summary.failures[0].title = other.title;
  assert.equal(validatedBrowserFailureSummary(summary, 'basic'), null);
});

test('reports the last allowlisted Event branch checkpoint for the failing WebKit case', () => {
  const r = report('authoring');
  const item = r.suites[0].specs.find(spec => spec.title.startsWith('publishes reviewed Event branching'));
  const webkit = item.tests.find(test => test.projectName === 'webkit-mobile-viewport');
  webkit.status = 'unexpected';
  webkit.results[0] = {
    status: 'timedOut', retry: 0, annotations: [
      { type: 'aq-journey-checkpoint', description: 'event-branch-header-publication' },
      { type: 'aq-journey-checkpoint', description: 'event-branch-long-response', extra: 'PRIVATE_PATH' },
    ],
  };
  const summary = browserFailureSummary('authoring', r);
  assert.deepEqual(summary.failures, [{
    title: item.title, project: 'webkit-mobile-viewport', status: 'timedOut', checkpoint: 'event-branch-long-response',
  }]);
  assert.deepEqual(validatedBrowserFailureSummary(summary, 'basic'), summary);
  summary.failures[0].title = r.suites[0].specs.find(spec => spec.title !== item.title).title;
  assert.equal(validatedBrowserFailureSummary(summary, 'basic'), null);
});

test('retains bounded Event branch setup and preview phases on authoring failures', () => {
  for (const checkpoint of [
    'event-branch-seed-common-version', 'event-branch-seed-draft', 'event-branch-seed-review-snapshot',
    'event-branch-seed-graph', 'event-branch-seed-presentation', 'event-branch-seed-campaign',
    'event-branch-seed-target', 'event-branch-seed-follow-up', 'event-branch-seed-follow-up-response',
    'event-branch-seed-campaign-publish', 'event-branch-seed-editor-reload', 'event-branch-seed-editor-setup',
    'event-branch-preview-command', 'event-branch-preview-dispatched', 'event-branch-preview-response',
  ]) {
    const r = report('authoring');
    const item = r.suites[0].specs.find(spec => spec.title.startsWith('publishes reviewed Event branching'));
    const webkit = item.tests.find(test => test.projectName === 'webkit-mobile-viewport');
    webkit.status = 'unexpected';
    webkit.results[0] = {
      status: 'failed', retry: 0, annotations: [
        { type: 'aq-journey-checkpoint', description: checkpoint },
      ],
    };
    const summary = browserFailureSummary('authoring', r);
    assert.deepEqual(summary.failures, [{
      title: item.title, project: 'webkit-mobile-viewport', status: 'failed', checkpoint,
    }]);
    assert.deepEqual(validatedBrowserFailureSummary(summary, 'basic'), summary);
    webkit.results[0].annotations.push({ type: 'aq-journey-checkpoint', description: checkpoint + '-PRIVATE_PATH' });
    assert.equal(browserFailureSummary('authoring', r).failures[0].checkpoint, undefined);
  }
});

test('reports the Event agenda checkpoint only for the agenda case', () => {
  const r = report('authoring');
  const item = r.suites[0].specs.find(spec => spec.title.startsWith('reschedules an Event'));
  item.tests[0].status = 'unexpected';
  item.tests[0].results[0] = {
    status: 'failed', retry: 0,
    annotations: [{ type: 'aq-journey-checkpoint', description: 'agenda-presentation-dates', extra: 'PRIVATE_PATH' }],
  };
  const summary = browserFailureSummary('authoring', r);
  assert.deepEqual(summary.failures, [{
    title: item.title, project: projects[0], status: 'failed', checkpoint: 'agenda-presentation-dates',
  }]);
  assert.deepEqual(validatedBrowserFailureSummary(summary, 'basic'), summary);
  summary.failures[0].title = r.suites[0].specs[0].title;
  assert.equal(validatedBrowserFailureSummary(summary, 'basic'), null);
});

test('reports bounded grant diagnostics only for the Workspace grant case', () => {
  const r = report('authoring');
  const item = r.suites[0].specs.find(spec => spec.title.startsWith('issues and revokes Workspace survey access'));
  item.tests[0].status = 'unexpected';
  item.tests[0].results[0] = {
    status: 'timedOut', retry: 0,
    annotations: [{ type: 'aq-journey-checkpoint', description: 'workspace-grant-revoke-reconnect', extra: 'PRIVATE_PATH' }],
  };
  const summary = browserFailureSummary('authoring', r);
  assert.deepEqual(summary.failures, [{
    title: item.title, project: projects[0], status: 'timedOut', checkpoint: 'workspace-grant-revoke-reconnect',
  }]);
  assert.deepEqual(validatedBrowserFailureSummary(summary, 'basic'), summary);
  summary.failures[0].title = r.suites[0].specs.find(spec => spec.title !== item.title).title;
  assert.equal(validatedBrowserFailureSummary(summary, 'basic'), null);
});

test('reports fixed template checkpoints only for the Workspace template case', () => {
  const r = report('authoring');
  const item = r.suites[0].specs.find(spec => spec.title.startsWith('selects a published Workspace template'));
  item.tests[0].status = 'unexpected';
  item.tests[0].results[0] = {
    status: 'timedOut', retry: 0,
    annotations: [{ type: 'aq-journey-checkpoint', description: 'template-event-apply', extra: 'PRIVATE_PATH' }],
  };
  const summary = browserFailureSummary('authoring', r);
  assert.deepEqual(summary.failures, [{
    title: item.title, project: projects[0], status: 'timedOut', checkpoint: 'template-event-apply',
  }]);
  assert.deepEqual(validatedBrowserFailureSummary(summary, 'basic'), summary);
  summary.failures[0].title = r.suites[0].specs[0].title;
  assert.equal(validatedBrowserFailureSummary(summary, 'basic'), null);
});

test('reports only fixed Event draft transport checkpoints for the cross-tenant journey', () => {
  const r = report('cross-tenant');
  const item = r.suites[0].specs[0];
  item.tests[0].status = 'unexpected';
  const checkpoint = { type: 'aq-journey-checkpoint', description: '' };
  const observation = { type: 'aq-event-create-observation', description: '' };
  item.tests[0].results[0] = { status: 'failed', retry: 0, annotations: [checkpoint, observation] };
  for (const description of ['event-draft-create-request-not-observed',
    'event-draft-create-request-failed', 'event-draft-create-request-without-response']) {
    checkpoint.description = description;
    const activation = { keydown: true, click: false, focused: true, disabled: false,
      request: description !== 'event-draft-create-request-not-observed' };
    observation.description = JSON.stringify(activation);
    const result = browserFailureSummary('cross-tenant', r);
    assert.equal(result.failures[0].checkpoint, description);
    assert.deepEqual(result.failures[0].activation, activation);
    assert.deepEqual(validatedBrowserFailureSummary(result, 'cross-tenant'), result);
  }
  checkpoint.description = 'event-draft-create-request-failed PRIVATE';
  assert.equal(browserFailureSummary('cross-tenant', r).failures[0].checkpoint, undefined);
});
