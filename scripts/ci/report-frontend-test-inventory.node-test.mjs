import assert from 'node:assert/strict';
import test from 'node:test';

import { compareFrontendInventories, reportFrontendInventory } from './report-frontend-test-inventory.mjs';

function selected(id) {
  return {
    projectName: 'chromium-desktop', testIdSha256: id, repeatEachIndex: 0,
    declaredExpectedStatus: 'passed', declaredSkipReasonSha256s: [],
  };
}

function report(tests, results, processExitCode = 0) {
  return reportFrontendInventory({
    schemaVersion: 1, scope: 'STATIC_ANGULAR_FULL_SUITE',
    discovery: { tests }, execution: { tests: results, processExitCode },
  });
}

test('joins discovery and outcomes while retaining first failure and retry cost', () => {
  const chosen = selected('first');
  const recovered = {
    ...chosen, outcome: 'flaky',
    attempts: [
      { retry: 0, status: 'failed', expectedStatus: 'passed', durationMs: 100 },
      { retry: 1, status: 'passed', expectedStatus: 'passed', durationMs: 200 },
    ],
  };
  const summary = report([chosen, selected('missing')], [recovered, selected('extra')]);
  const desktop = summary.projects['chromium-desktop'];
  assert.equal(desktop.selected, 2);
  assert.equal(desktop.missing, 1);
  assert.equal(desktop.firstFailure, 1);
  assert.equal(desktop.retryRecovery, 1);
  assert.equal(desktop.retryMs, 200);
  assert.equal(summary.unselected.length, 1);
  assert.equal(summary.unresolved.length, 1);
});

test('preserves unexplained skips and an interrupted attempt', () => {
  const tests = ['skipped', 'interrupted'].map(selected);
  const results = tests.map((entry) => ({
    ...entry, attempts: [{ retry: 0, status: entry.testIdSha256, durationMs: 0 }],
  }));
  const summary = report(tests, results, 1);
  assert.equal(summary.projects['chromium-desktop'].skipped, 1);
  assert.equal(summary.projects['chromium-desktop'].interrupted, 1);
  assert.equal(summary.processExitCode, 1);
  assert.equal(summary.unresolved.length, 2);
});

test('exposes zero discovery and rejects duplicate identities', () => {
  assert.equal(report([], []).zeroDiscovery, true);
  assert.throws(() => report([selected('same'), selected('same')], []), /Duplicate/);
});

test('retains runtime skip evidence without requiring a declaration at discovery', () => {
  const entry = selected('runtime-only');
  const executed = {
    ...entry, finalExpectedStatus: 'skipped',
    attempts: [{
      retry: 0, status: 'skipped', expectedStatus: 'skipped',
      skipReasonSha256s: ['a'.repeat(64)], durationMs: 0,
    }],
  };
  const summary = report([entry], [executed]);
  assert.equal(summary.projects['chromium-desktop'].runtimeOnlySkips, 1);
  assert.deepEqual(summary.skipEvidence[0].runtime, executed.attempts[0].skipReasonSha256s);
  assert.deepEqual(summary.unresolved, []);

  executed.finalExpectedStatus = 'passed';
  assert.equal(report([entry], [executed]).unresolved.length, 1);
});

test('comparison catches equal-count substitution, extra retries and skip reason drift', () => {
  const before = ['removed', 'retried', 'skipped'].map(selected);
  const after = ['added', 'retried', 'skipped'].map(selected);
  const attempt = { retry: 0, status: 'passed', expectedStatus: 'passed', durationMs: 10 };
  function results(entries, reason) {
    return [
      { ...entries[0], attempts: [attempt] },
      { ...entries[1], attempts: [attempt] },
      {
        ...entries[2], finalExpectedStatus: 'skipped',
        attempts: [{ ...attempt, status: 'skipped', expectedStatus: 'skipped', skipReasonSha256s: [reason] }],
      },
    ];
  }
  const candidateResults = results(after, 'b'.repeat(64));
  candidateResults[1].attempts = [{ ...attempt, status: 'failed' }, { ...attempt, retry: 1 }];
  const reference = { ...report(before, results(before, 'a'.repeat(64))), sourceSha: 'first' };
  const candidate = { ...report(after, candidateResults), sourceSha: 'second' };
  const delta = compareFrontendInventories(reference, candidate);
  for (const [field, id] of [['missing', 'removed'], ['added', 'added'],
    ['changedAttempts', 'retried'], ['changedSkipReasons', 'skipped']]) {
    assert.deepEqual(delta[field].map(key => JSON.parse(key)[1]), [id]);
  }
  assert.equal(delta.sameSource, false);
  assert.deepEqual(compareFrontendInventories(reference, reference).changedAttempts, []);
  assert.equal(delta.processDurationDeltaMs, null);
});

test('process timing compares worker settings independently of test attempt time', () => {
  const entry = selected('unchanged');
  const summarize = (workers, durationMs) => reportFrontendInventory({
    schemaVersion: 1, scope: 'STATIC_ANGULAR_FULL_SUITE',
    settings: { workers },
    discovery: { tests: [entry], rosterSha256: 'a'.repeat(64) },
    execution: { durationMs, tests: [{
      ...entry, attempts: [{ retry: 0, status: 'passed', expectedStatus: 'passed', durationMs: 10 }],
    }] },
  });
  const delta = compareFrontendInventories(summarize(1, 30), summarize(2, 20));
  assert.equal(delta.reference.workers, 1);
  assert.equal(delta.candidate.workers, 2);
  assert.equal(delta.sameDiscovery, true);
  assert.equal(delta.processDurationDeltaMs, -10);
  assert.deepEqual(delta.changedAttempts, []);
});
