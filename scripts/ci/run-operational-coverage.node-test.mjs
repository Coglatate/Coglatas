import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exceededCoverageLimits, normalizeOperationalLcov, validateCoverageTotals,
  validateTestResults } from './run-operational-coverage.mjs';

const tap = '# tests 133\n# pass 133\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n';
const lcov = [
  'TN:', 'SF:src.mjs', 'FN:1,first', 'FN:2,second', 'FNDA:1,first', 'FNDA:0,second',
  'FNF:2', 'FNH:1', 'BRDA:1,0,0,1', 'BRDA:2,1,0,-', 'BRF:2', 'BRH:1',
  'DA:1,1', 'DA:2,0', 'LF:2', 'LH:1', 'end_of_record',
].join('\n');

test('accepts the entire passing TAP cohort', () => {
  assert.equal(validateTestResults(tap.replaceAll('\n', '\r\n')).pass, 133);
});

test('rejects omitted, failed, skipped, cancelled and duplicate summary counts', () => {
  for (const [before, after] of [['tests 133', 'tests 132'], ['fail 0', 'fail 1'],
    ['skipped 0', 'skipped 1'], ['cancelled 0', 'cancelled 1'], ['todo 0', 'todo 1'], ['pass 133', '']]) {
    assert.throws(() => validateTestResults(tap.replace(before, after)));
  }
  assert.throws(() => validateTestResults(tap + '# pass 133\n'));
});

test('reconciles coverage totals against original records', () => {
  assert.deepEqual(validateCoverageTotals(lcov), { line: [1, 2], branch: [1, 2], function: [1, 2] });
});

test('rejects missing and inconsistent report records', () => {
  for (const [before, after] of [['DA:1,1', 'DA:1,0'], ['BRDA:2,1,0,-', 'BRDA:2,1,0,1'],
    ['FNDA:0,second', 'FNDA:0,other'], ['FNH:1', 'FNH:2'], ['LF:2', 'LF:1']]) {
    assert.throws(() => validateCoverageTotals(lcov.replace(before, after)));
  }
  assert.throws(() => validateCoverageTotals(''));
});

test('normalizes source order, row order, line endings, and path separators', () => {
  const first = lcov.replace('src.mjs', 'scripts/src.mjs');
  const second = lcov.replace('TN:\n', '').replace('src.mjs', 'lib.mjs');
  const rows = first.split('\n').slice(2, -1).toReversed();
  const windows = ['TN:', second, 'SF:scripts\\src.mjs', ...rows, 'end_of_record', ''].join('\r\n');
  assert.equal(normalizeOperationalLcov(windows), normalizeOperationalLcov(first + '\n' + second));
});

test('retains changed hit locations and branch and function identifiers', () => {
  const changed = lcov.replace('DA:1,1\nDA:2,0', 'DA:1,0\nDA:2,1');
  assert.deepEqual(validateCoverageTotals(changed), validateCoverageTotals(lcov));
  for (const other of [changed, lcov.replace('BRDA:2,1,0,-', 'BRDA:2,7,0,-'),
    lcov.replaceAll('second', 'other'), lcov.replace('BRDA:2,1,0,-', 'BRDA:2,1,0,0')]) {
    assert.notEqual(normalizeOperationalLcov(other), normalizeOperationalLcov(lcov));
  }
});

test('rejects malformed, missing and duplicate records before producing a comparison', () => {
  for (const invalid of ['', lcov + '\n' + lcov, lcov.replace('end_of_record', ''),
    lcov.replace('src.mjs', '../src.mjs'), lcov.replace('DA:1,1', 'DA:1,1\nDA:1,1'),
    lcov.replace('BRDA:1,0,0,1', 'BRDA:1,0,0,1\nBRDA:1,0,0,1'), lcov.replace('DA:2,0', 'DA:2,?')]) {
    assert.throws(() => normalizeOperationalLcov(invalid));
  }
});

test('enforces explicit coverage limits with integer ratios and rejects absent metrics', () => {
  const coverage = validateCoverageTotals(lcov);
  assert.deepEqual(exceededCoverageLimits(coverage, { line: 5000, branch: 5000, function: 5000 }), []);
  assert.deepEqual(exceededCoverageLimits(coverage, { line: 5001, branch: 5000, function: 5001 }), ['function', 'line']);
  assert.throws(() => exceededCoverageLimits(coverage, { line: 5000 }));
  assert.throws(() => exceededCoverageLimits(coverage, { line: 5000, branch: '5000', function: 5000 }));
  assert.throws(() => exceededCoverageLimits({ ...coverage, branch: [0, 0] }, { line: 0, branch: 0, function: 0 }));
});
