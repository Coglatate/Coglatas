import assert from 'node:assert/strict';
import test from 'node:test';
import { reportVerificationTiming } from './report-verification-timing.mjs';

const cohort = {
  tier: 'push',
  triggeredAt: '2026-12-20T00:00:00Z',
  complete: true,
  runs: [
    { id: 1, completedAt: '2026-12-20T00:20:00Z' },
    { id: 2, completedAt: '2026-12-20T00:30:00Z' },
  ],
};

test('Push uses the last applicable completion and includes the trigger interval', () => {
  assert.deepEqual(reportVerificationTiming(cohort), {
    tier: 'push', targetSeconds: 1800, elapsedSeconds: 1800, timing: 'within-target',
  });
  const runs = [...cohort.runs, { id: 3, completedAt: '2026-12-20T00:30:01Z' }];
  assert.equal(reportVerificationTiming({ ...cohort, runs }).timing, 'over-target');
});

test('Nightly has a six-hour target and Weekly only reports observed elapsed time', () => {
  const runs = [{ id: 1, completedAt: '2026-12-20T06:00:01Z' }];
  assert.equal(reportVerificationTiming({ ...cohort, tier: 'nightly', runs }).timing, 'over-target');
  assert.deepEqual(reportVerificationTiming({ ...cohort, tier: 'weekly', runs }), {
    tier: 'weekly', targetSeconds: null, elapsedSeconds: 21601, timing: 'observed',
  });
});

test('unknown or unfinished evidence cannot establish timing compliance', () => {
  for (const change of [
    { complete: false },
    { runs: [] },
    { runs: [{ id: 1, completedAt: null }] },
  ]) {
    assert.equal(reportVerificationTiming({ ...cohort, ...change }).timing, 'inconclusive');
  }
  assert.throws(() => reportVerificationTiming({ ...cohort, runs: [cohort.runs[0], cohort.runs[0]] }), /unique/);
  assert.throws(() => reportVerificationTiming({
    ...cohort, runs: [{ id: 1, completedAt: '2026-12-19T23:59:59Z' }],
  }), /before its trigger/);
});
