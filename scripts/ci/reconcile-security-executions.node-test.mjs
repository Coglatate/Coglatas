import assert from 'node:assert/strict';
import test from 'node:test';
import { reconcileSecurityExecutions } from './reconcile-security-executions.mjs';

const sha = 'a'.repeat(40);
const check = {
  id: 'scheduled-scanner', sha, applicability: 'required',
  dueAt: '2026-12-24T12:00:00Z', deadline: '2026-12-24T13:00:00Z',
};
const execution = {
  checkId: check.id, runId: 100, attempt: 1, sha, outcome: 'pass',
  createdAt: '2026-12-24T12:01:00Z', completedAt: '2026-12-24T12:02:00Z',
};
const capture = {
  asOf: '2026-12-25T00:00:00Z', providerAvailable: true,
  expectations: [check], executions: [],
  exceptions: [{ id: 'synthetic-advisory', expiresOn: '2026-12-24' }],
};
const status = changes => reconcileSecurityExecutions({ ...capture, ...changes }).checks[0].status;

test('missing, stale, skipped and unavailable runs remain distinct', () => {
  assert.equal(status({}), 'missed');
  assert.equal(status({ asOf: '2026-12-24T12:30:00Z' }), 'awaiting');
  assert.equal(status({ executions: [{ ...execution, sha: 'b'.repeat(40) }] }), 'stale');
  assert.equal(status({ executions: [{ ...execution, outcome: 'skipped' }] }), 'skipped');
  assert.equal(status({ providerAvailable: false, executions: [execution] }), 'provider-unavailable');
});

test('exact successful retries retain the failed first attempt and distinguish lateness', () => {
  const failed = { ...execution, outcome: 'failure' };
  const retried = { ...execution, attempt: 2 };
  const distinctRun = { ...execution, runId: 101 };
  const result = reconcileSecurityExecutions({ ...capture, executions: [retried, failed] }).checks[0];
  assert.equal(result.status, 'retry-pass-after-failure');
  assert.deepEqual(result.attempts.map(attempt => attempt.outcome), ['failure', 'pass']);
  assert.equal(status({ executions: [failed, distinctRun] }), 'pass');
  assert.equal(status({ executions: [{ ...execution, completedAt: '2026-12-24T13:01:00Z' }] }), 'late-pass');
});

test('automation errors and cancellations cannot appear as a finding or a pass', () => {
  for (const outcome of ['tool-error', 'cancelled', 'failure']) {
    assert.equal(status({ executions: [{ ...execution, outcome }] }), outcome);
  }
  assert.equal(status({ executions: [{ ...execution, outcome: 'running', completedAt: null }] }), 'running');
});

test('the UTC exception boundary is independent of a passing run', () => {
  assert.equal(reconcileSecurityExecutions({ ...capture, asOf: '2026-12-24T23:59:59Z' }).exceptions[0].status, 'active');
  assert.equal(reconcileSecurityExecutions({ ...capture, executions: [execution] }).exceptions[0].status, 'expired');
});

test('an explained exclusion is explicit and malformed attempt evidence fails', () => {
  const excluded = { ...check, applicability: 'not-applicable', reason: 'Manual release workflow.' };
  assert.equal(status({ expectations: [excluded] }), 'not-applicable');
  assert.throws(() => status({ expectations: [{ ...excluded, reason: '' }] }), /reason/);
  assert.throws(() => status({ executions: [execution, execution] }), /duplicate/);
  assert.throws(() => status({ executions: [{ ...execution, completedAt: null }] }), /timestamps/);
});

test('an acknowledged failure stays unresolved until an exact-candidate retry passes', () => {
  const failed = { ...execution, outcome: 'failure' };
  const wrongCandidate = {
    ...execution, runId: 101, sha: 'b'.repeat(40),
    createdAt: '2026-12-24T12:03:00Z', completedAt: '2026-12-24T12:04:00Z',
  };
  const retry = {
    ...execution, attempt: 2,
    createdAt: '2026-12-24T12:06:00Z', completedAt: '2026-12-24T12:07:00Z',
  };

  const opened = reconcileSecurityExecutions({
    ...capture, asOf: '2026-12-24T12:02:00Z', executions: [failed],
  }).checks[0];
  assert.equal(opened.status, 'failure');

  // The synthetic operator acknowledges at 12:05 UTC and reviews the wrong-candidate pass.
  const acknowledged = reconcileSecurityExecutions({
    ...capture, asOf: '2026-12-24T12:05:00Z', executions: [failed, wrongCandidate],
  }).checks[0];
  assert.equal(acknowledged.status, 'failure');

  const resolved = reconcileSecurityExecutions({
    ...capture, asOf: '2026-12-24T12:08:00Z', executions: [failed, wrongCandidate, retry],
  }).checks[0];
  assert.equal(resolved.status, 'retry-pass-after-failure');
  for (const stage of [opened, acknowledged, resolved]) {
    assert.equal(stage.id, check.id);
    assert.equal(stage.sha, check.sha);
    assert.deepEqual(stage.attempts[0], opened.attempts[0]);
  }
  assert.equal(resolved.attempts.at(-1).sha, sha);
  assert.equal(resolved.attempts.at(-1).attempt, 2);
});
