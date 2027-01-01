import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateCoverageTotals, validateTestResults } from './run-operational-coverage.mjs';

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
