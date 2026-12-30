import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { buildVitestReceipt, compareVitestReceipts } from './reconcile-vitest-shard-trial.mjs';

const identity = { sourceSha: 'a'.repeat(40), runId: '15', runAttempt: '1' };
const root = resolve('frontend');
const suite = (file, ...cases) => ({
  name: join(root, file), status: 'passed',
  assertionResults: cases.map(([fullName, status]) => ({ fullName, status })),
});
function receipt(lane, ...testResults) {
  const statuses = testResults.flatMap(item => item.assertionResults.map(result => result.status));
  return buildVitestReceipt({
    success: true, numFailedTests: 0, numFailedTestSuites: 0, numTotalTests: statuses.length,
    numPassedTests: statuses.filter(status => status === 'passed').length,
    numPendingTests: statuses.filter(status => status === 'skipped').length,
    numTodoTests: statuses.filter(status => status === 'todo').length,
    testResults,
  }, root, identity, lane);
}

test('reconciles outcomes and multiplicity without publishing paths or test names', () => {
  const a = suite('synthetic-a.spec.ts', ['private case', 'passed'], ['private case', 'passed']);
  const b = suite('synthetic-b.spec.ts', ['private case', 'passed'], ['omitted', 'skipped'], ['future', 'todo']);
  const control = receipt('control', a, b);
  const first = receipt('first', a);
  const second = receipt('second', b);
  assert.doesNotMatch(JSON.stringify(control), /synthetic|private case/);
  assert.deepEqual(compareVitestReceipts([control, first, second], identity), { passed: 3, skipped: 1, todo: 1, total: 5 });
  assert.throws(() => compareVitestReceipts([control, first], identity), /both Vitest shards/);
  assert.throws(() => compareVitestReceipts([control, first, { ...second, runAttempt: '2' }], identity), /identity/);
  assert.throws(() => compareVitestReceipts([control, first, receipt('second', a)], identity), /overlap/);
  const wrongCount = { ...first, rows: [[first.rows[0][0], 1]] };
  assert.throws(() => compareVitestReceipts([control, wrongCount, second], identity), /multiplicity/);
  const wrongOutcome = { ...first, rows: [[first.rows[0][0].replace(':passed', ':skipped'), 2]] };
  assert.throws(() => compareVitestReceipts([control, wrongOutcome, second], identity), /outcomes/);
});

test('rejects failed and unfinished suites and files outside the tested workspace', () => {
  const passed = suite('valid.spec.ts', ['reported test', 'passed']);
  assert.throws(() => receipt('control', { ...passed, status: 'failed' }), /successful nonempty/);
  assert.throws(() => receipt('control', passed, suite('unfinished.spec.ts', ['pending case', 'pending'])), /final passing/);
  assert.throws(() => receipt('control', suite('../outside.spec.ts', ['test', 'passed'])), /inside the frontend/);
});
