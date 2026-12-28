import assert from 'node:assert/strict';
import test from 'node:test';
import { collectScheduledSecurityExecutions } from './collect-scheduled-security-executions.mjs';

const sha = 'a'.repeat(40);
const input = { day: '2026-12-20', sha, asOf: '2026-12-21T04:00:00Z' };
const listed = {
  id: 100, run_attempt: 2, head_sha: sha, event: 'schedule', head_branch: 'main',
  path: '.github/workflows/osv-scanner.yml', created_at: '2026-12-20T09:00:00Z',
};

test('collector preserves native attempts and reports an absent independent schedule', () => {
  const read = (path, paginate) => {
    if (path.includes('osv-scanner.yml/runs?')) {
      assert.equal(paginate, true);
      return [{ workflow_runs: [listed] }];
    }
    if (path.includes('trivy-repository.yml/runs?')) return [{ workflow_runs: [] }];
    const attempt = Number(path.split('/').at(-1));
    return {
      id: listed.id, run_attempt: attempt, head_sha: sha, status: 'completed',
      conclusion: attempt === 1 ? 'failure' : 'success',
      run_started_at: `2026-12-20T09:0${attempt}:00Z`,
      updated_at: `2026-12-20T09:0${attempt}:59Z`,
    };
  };
  const { checks } = collectScheduledSecurityExecutions(input, read);
  assert.equal(checks[0].status, 'retry-pass-after-failure');
  assert.deepEqual(checks[0].attempts.map(attempt => attempt.outcome), ['unclassified-failure', 'pass']);
  assert.equal(checks[1].status, 'missed');
});

test('a provider failure cannot make a missing run on that workflow look like a missed schedule', () => {
  const result = collectScheduledSecurityExecutions(input, path => {
    if (path.includes('osv-scanner.yml')) throw new Error('Synthetic outage');
    return [{ workflow_runs: [] }];
  });
  assert.deepEqual(result.unavailable, ['osv-full-inventory']);
  assert.deepEqual(result.checks.map(check => check.status), ['provider-unavailable', 'missed']);
});
