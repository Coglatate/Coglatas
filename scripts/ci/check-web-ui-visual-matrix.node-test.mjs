import assert from 'node:assert/strict';
import { test } from 'node:test';
import { selectMatrixCases, summarizeMatrix } from './check-web-ui-visual-matrix.mjs';

const file = 'tests/ui/angular-smoke.spec.ts';
const title = 'matches approved Angular P0 screenshot baselines';
const desktop = 'chromium-desktop';
const mobile = 'chromium-mobile';
const manifest = { schemaVersion: 1, cases: [{ id: 'screenshot', kind: 'linux-pixel-assertion',
  baseline: 'tests/ui/__angular_snapshots__/linux/angular-smoke.spec.ts/desktop-shell-workspaces.png',
  file, title, projects: [desktop] }] };
const identities = [desktop, mobile].map((projectName, index) => ({
  projectName, repeatEachIndex: 0, testIdSha256: ['a', 'b'][index].repeat(64),
}));
const discovery = identities.map((identity) => ({ ...identity, file, title }));
const observation = () => ({
  discovery: { tests: identities.map((identity) => ({
    ...identity, declaredExpectedStatus: 'passed', declaredSkipReasonSha256s: [],
  })) },
  execution: { status: 'passed', processExitCode: 0, globalErrorCount: 0, tests: identities.map((identity) => ({
    ...identity, outcome: 'expected', finalExpectedStatus: 'passed',
    attempts: [{ retry: 0, status: 'passed', expectedStatus: 'passed', skipReasonSha256s: [] }],
  })) },
});

test('joins the selected file, title, project, and exact Playwright identity', () => {
  assert.equal(selectMatrixCases(manifest, discovery)[0].identity.testIdSha256, 'a'.repeat(64));
  const result = summarizeMatrix(manifest, discovery, observation());
  assert.equal(result.passed, true);
  assert.deepEqual(result.cases[0].attempts, [{ retry: 0, status: 'passed', expectedStatus: 'passed', skipReasonCount: 0 }]);
});

test('refuses zero, duplicate, wrong-project, and drifted full-suite discovery', () => {
  assert.throws(() => selectMatrixCases(manifest, []), /must discover exactly once/);
  assert.throws(() => selectMatrixCases(manifest, [discovery[0], ...discovery]), /must discover exactly once/);
  assert.throws(() => selectMatrixCases(manifest, [discovery[1]]), /must discover exactly once/);
  assert.throws(() => summarizeMatrix(manifest, [discovery[0]], observation()), /full static suite observation/);
  assert.throws(() => summarizeMatrix(manifest, discovery, { ...observation(), execution: { tests: [] } }), /Missing execution result/);
});

test('retains a selected skip or flaky attempt and rejects whole-suite failure', () => {
  const skipped = observation();
  const selected = skipped.execution.tests[0];
  selected.attempts[0] = { retry: 0, status: 'skipped', expectedStatus: 'skipped', skipReasonSha256s: ['c'.repeat(64)] };
  selected.finalExpectedStatus = 'skipped';
  selected.outcome = 'skipped';
  const skipSummary = summarizeMatrix(manifest, discovery, skipped);
  assert.equal(skipSummary.passed, false);
  assert.equal(skipSummary.cases[0].attempts[0].skipReasonCount, 1);

  const flaky = observation();
  const testResult = flaky.execution.tests[0];
  testResult.attempts[0].status = 'failed';
  testResult.attempts.push({ retry: 1, status: 'passed', expectedStatus: 'passed', skipReasonSha256s: [] });
  testResult.outcome = 'flaky';
  const flakySummary = summarizeMatrix(manifest, discovery, flaky);
  assert.equal(flakySummary.passed, false);
  assert.deepEqual(flakySummary.cases[0].attempts.map(({ retry, status }) => [retry, status]), [[0, 'failed'], [1, 'passed']]);

  const failedRun = observation();
  failedRun.execution.status = 'failed';
  failedRun.execution.processExitCode = 1;
  assert.equal(summarizeMatrix(manifest, discovery, failedRun).passed, false);
});
