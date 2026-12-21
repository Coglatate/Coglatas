import assert from 'node:assert/strict';
import test from 'node:test';

import { reportFrontendInventory } from './report-frontend-test-inventory.mjs';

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
