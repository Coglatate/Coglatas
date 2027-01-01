import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { normalizeV8 } from './operational-v8.mjs';
import { exceededCoverageLimits, normalizeOperationalLcov, validateCoverageTotals,
  validateTestResults } from './run-operational-coverage.mjs';

const tap = '# tests 133\n# pass 133\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n';
const lcov = [
  'TN:', 'SF:src.mjs', 'FN:1,first', 'FN:2,second', 'FNDA:1,first', 'FNDA:0,second',
  'FNF:2', 'FNH:1', 'BRDA:1,0,0,1', 'BRDA:2,1,0,-', 'BRF:2', 'BRH:1',
  'DA:1,1', 'DA:2,0', 'LF:2', 'LH:1', 'end_of_record',
].join('\n');

test('semantic V8 coverage distinguishes omitted functions and opposite arms on the same line', () => {
  const root = mkdtempSync(join(tmpdir(), 'operational-v8-'));
  try {
    const source = 'export const choose = value => value ? 1 : 2;\nexport const extra = () => 3;\n';
    const subject = join(root, 'fixture.mjs');
    writeFileSync(subject, source);
    const script = {
      url: pathToFileURL(subject).href,
      functions: [
        { functionName: '', isBlockCoverage: true, ranges: [{ startOffset: 0, endOffset: source.length, count: 1 }] },
        { functionName: 'choose', isBlockCoverage: true, ranges: [
          { startOffset: 22, endOffset: 44, count: 2 },
          { startOffset: 37, endOffset: 40, count: 1 },
          { startOffset: 41, endOffset: 44, count: 1 },
        ] },
        { functionName: 'extra', isBlockCoverage: true, ranges: [{ startOffset: 67, endOffset: 74, count: 1 }] },
      ],
    };
    const normalize = (...scripts) => normalizeV8(root, ['fixture.mjs'], scripts.map(entry => ({ result: [entry] })));
    assert.deepEqual(normalize(script, script), normalize(script));
    const missingBranch = structuredClone(script);
    missingBranch.functions[1].ranges[1].count = 0;
    const oppositeBranch = structuredClone(script);
    oppositeBranch.functions[1].ranges[2].count = 0;
    assert.notDeepEqual(normalize(missingBranch), normalize(oppositeBranch));
    const missingFunction = structuredClone(script);
    missingFunction.functions[2].ranges[0].count = 0;
    assert.notDeepEqual(normalize(missingFunction), normalize(script));
    assert.deepEqual(normalize(missingBranch, missingFunction), normalize(script));
    assert.deepEqual(normalize(missingFunction, missingBranch), normalize(script));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('native coverage changes when a branch or a function never executes', () => {
  const root = mkdtempSync(join(tmpdir(), 'operational-v8-native-'));
  try {
    const subject = join(root, 'fixture.mjs');
    writeFileSync(subject, [
      'function choose(value) { return value ? 1 : 2; }',
      'function extra() { return 3; }',
      'choose(true);',
      'if (process.argv[2] !== "branch") choose(false);',
      'if (process.argv[2] !== "function") extra();',
    ].join('\n'));
    const run = mode => {
      const raw = join(root, mode);
      mkdirSync(raw);
      const child = spawnSync(process.execPath, [subject, mode], {
        env: { ...process.env, NODE_V8_COVERAGE: raw },
      });
      assert.equal(child.status, 0, child.stderr.toString());
      const snapshots = readdirSync(raw).map(name => JSON.parse(readFileSync(join(raw, name))));
      return normalizeV8(root, ['fixture.mjs'], snapshots)['fixture.mjs'].functions;
    };
    const full = run('complete');
    const branch = run('branch');
    const fn = run('function');
    const named = (results, name) => results.find(result => result.identity[1] === name);
    assert.equal(named(branch, 'choose').covered, true);
    assert.ok(named(branch, 'choose').blocks.some(([, covered]) => !covered));
    assert.ok(named(full, 'choose').blocks.every(([, covered]) => covered));
    assert.equal(named(full, 'extra').covered, true);
    assert.equal(named(fn, 'extra').covered, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the portability command writes its summary only when given an output path', () => {
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const fixture = mkdtempSync(join(tmpdir(), 'operational-summary-'));
  try {
    const trx = join(fixture, 'portable.trx');
    const summary = join(fixture, 'cohort-step-summary.md');
    const policy = JSON.parse(readFileSync(join(root, 'scripts/ci/os-portability.contract.json'), 'utf8'));
    const minimum = policy.dotnet.minimumTests;
    const zeroCounters = ['failed', 'error', 'timeout', 'aborted', 'inconclusive', 'notRunnable',
      'notExecuted', 'disconnected', 'warning', 'completed', 'inProgress', 'pending', 'passedButRunAborted'];
    const attributes = [`total="${minimum}"`, `executed="${minimum}"`, `passed="${minimum}"`,
      ...zeroCounters.map(name => `${name}="0"`)];
    writeFileSync(trx, `<TestRun><Counters ${attributes.join(' ')} /></TestRun>`);
    const run = env => spawnSync(process.execPath, ['scripts/ci/verify-os-portability-results.mjs', '--trx', trx],
      { cwd: root, env, encoding: 'utf8' });
    const cleanEnv = { ...process.env };
    delete cleanEnv.GITHUB_STEP_SUMMARY;
    const without = run(cleanEnv);
    assert.equal(without.status, 0, without.stderr);
    assert.equal(existsSync(summary), false);
    const withSummary = run({ ...cleanEnv, GITHUB_STEP_SUMMARY: summary });
    assert.equal(withSummary.status, 0, withSummary.stderr);
    assert.equal(without.stdout, withSummary.stdout);
    assert.match(readFileSync(summary, 'utf8'), /Portable \.NET subset/);
    const unreachable = run({ ...cleanEnv, GITHUB_STEP_SUMMARY: join(fixture, 'missing', 'summary.md') });
    assert.equal(unreachable.status, 1);
    assert.match(unreachable.stderr, /ENOENT/);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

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
