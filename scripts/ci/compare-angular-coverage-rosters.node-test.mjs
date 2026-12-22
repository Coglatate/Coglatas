import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import test from 'node:test';
import { compareAngularRosters } from './compare-angular-coverage-rosters.mjs';

const root = resolve('frontend');
const fixture = () => ({
  success: true,
  numTotalTests: 2,
  numPassedTests: 2,
  testResults: [{
    name: resolve(root, 'src/app/example.spec.ts'),
    status: 'passed',
    assertionResults: ['first', 'second'].map(fullName => ({ fullName, status: 'passed' })),
  }],
});

test('accepts the same passing cases in another order', () => {
  const instrumented = fixture();
  instrumented.testResults[0].assertionResults.reverse();
  const result = compareAngularRosters(fixture(), instrumented, root);
  assert.equal(result.files, 1);
  assert.equal(result.tests, 2);
  assert.match(result.rosterSha256, /^[a-f0-9]{64}$/);
});

test('rejects changed identities even when all counts match', () => {
  const instrumented = fixture();
  instrumented.testResults[0].assertionResults[0].fullName = 'replacement';
  assert.throws(() => compareAngularRosters(fixture(), instrumented, root), /identities differ/);
});

test('rejects a skipped case, false counters, and a path outside the checkout', () => {
  for (const [mutate, error] of [
    [report => { report.testResults[0].assertionResults[0].status = 'pending'; }, /non-passing/],
    [report => { report.numPassedTests = 1; }, /counts/],
    [report => { report.testResults[0].name = resolve(root, '../other.spec.ts'); }, /Out-of-workspace/],
  ]) {
    const instrumented = fixture();
    mutate(instrumented);
    assert.throws(() => compareAngularRosters(fixture(), instrumented, root), error);
  }
});
