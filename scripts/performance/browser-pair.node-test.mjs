import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareCaptures, localOrigin } from './browser-pair.mjs';

const scenarios = ['myTasks', 'kanban', 'gantt'];
function makeCapture(sampleId, revision, offset) {
  return {
    schemaVersion: 1,
    sampleId,
    revision,
    compatibility: { sampleCount: 5, fixtureSha256: 'a'.repeat(64), browserVersion: '156', viewport: { width: 1366, height: 768 } },
    outcomes: Object.fromEntries(scenarios.map((scenario) => {
      const counts = { items: 11 };
      return [scenario, {
        warmup: { status: 'passed', iteration: 0, counts, metrics: { readyMs: 999999 } },
        attempts: Array.from({ length: 5 }, (_, index) => ({
          iteration: index + 1, status: 'passed', counts,
          metrics: { readyMs: (index + 1) * 10 + offset, scrollMs: null, children: 44, jsHeapBytes: 20000,
            tabInteractionMs: scenario === 'myTasks' ? null : index * 2 },
        })),
      }];
    })),
  };
}

test('compares independent captures on the same source, excluding warm-up and retaining variability', () => {
  const revision = 'b'.repeat(40);
  const baseline = makeCapture('baseline', revision, 0);
  const candidate = makeCapture('repeat', revision, 4);
  const result = compareCaptures(baseline, candidate);
  assert.equal(result.purpose, 'diagnostic-only');
  assert.equal(result.baseline.revision, revision);
  assert.equal(result.candidate.revision, revision);
  const { metrics, measuredPerArm } = result.scenarioComparisons.kanban;
  assert.equal(measuredPerArm, 5);
  assert.deepEqual(metrics.readyMs.baseline, { p50: 30, p95: 50, min: 10, max: 50, standardDeviation: Math.sqrt(200) });
  assert.deepEqual(metrics.readyMs.delta, { p50: 4, p95: 4, min: 4, max: 4, standardDeviation: 0 });
  assert.deepEqual(metrics.scrollMs, { status: 'not-applicable' });
  assert.equal(baseline.outcomes.kanban.warmup.metrics.readyMs, 999999);
});

test('refuses reused captures, mismatched settings, unstable workloads and failed or missing samples', () => {
  const before = makeCapture('before', 'b'.repeat(40), 0);
  const after = makeCapture('after', 'c'.repeat(40), 0);
  assert.ok(compareCaptures(before, after));
  assert.throws(() => compareCaptures(before, before), /independently recorded/);
  assert.throws(() => compareCaptures(before, { ...after, compatibility: { ...after.compatibility, browserVersion: '157' } }), /Incompatible/);
  const changedFixture = structuredClone(after);
  for (const outcome of [changedFixture.outcomes.gantt.warmup, ...changedFixture.outcomes.gantt.attempts]) {
    outcome.counts = { items: 12 };
  }
  assert.throws(() => compareCaptures(before, changedFixture), /fixture cardinality/);
  after.outcomes.myTasks.attempts[1].counts = { items: 900 };
  assert.throws(() => compareCaptures(before, after), /fixture changed/);
  after.outcomes.myTasks.attempts[1].status = 'skipped';
  assert.throws(() => compareCaptures(before, after), /failed sample/);
  after.outcomes.kanban.attempts.length = 3;
  assert.throws(() => compareCaptures(before, { ...after, outcomes: { ...after.outcomes, myTasks: before.outcomes.myTasks } }), /incomplete/);
});

test('refuses absent or incomparable measurements and the old single-capture format', () => {
  const before = makeCapture('before', 'b'.repeat(40), 0);
  const after = makeCapture('after', 'c'.repeat(40), 0);
  assert.throws(() => compareCaptures(before, { sourceSha: after.revision, results: {} }), /capture format/);
  after.outcomes.gantt.attempts[4].metrics.scrollMs = 19;
  assert.throws(() => compareCaptures(before, after), /applicability differs/);
  delete after.outcomes.gantt.attempts[4].metrics.readyMs;
  assert.throws(() => compareCaptures(before, after), /readyMs is invalid/);
});

test('admits only explicit numerical loopback HTTP endpoints', () => {
  assert.equal(localOrigin('http://127.0.0.1:45180'), 'http://127.0.0.1:45180');
  assert.equal(localOrigin('http://[::1]:45181/'), 'http://[::1]:45181');
  for (const url of ['http://localhost:45180', 'https://127.0.0.1:45180', 'http://127.0.0.1:45180/app',
    'http://127.0.0.1', 'http://127.0.0.1:80', 'http://127.0.0.1:45180?x=y',
    'http://127.0.0.1@other.example:45180', 'http://127.0.0.2:45180', 'http://coglatas.example:45180']) {
    assert.throws(() => localOrigin(url));
  }
});
