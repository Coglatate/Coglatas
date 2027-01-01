import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readOwnedRepositoryText, trustedGitExecutable, validateNodeCoverage } from './verify-sonar-node-coverage.mjs';
import { normalizeV8 } from './operational-v8.mjs';

const testFiles = [
  'frontend/scripts/av-mig-source.node-test.mjs',
  'scripts/ci/check-npm-audit-baseline.node-test.mjs',
  'tests/ci/os-portability-contract.node-test.mjs',
  'tests/ui/compat-critical-contract.node-test.mjs',
  'tests/ui/fixed-sha-evidence.node-test.mjs',
  'tests/ui/real-backend-authorization-frame.node-test.mjs',
  'scripts/security/sec-arch-runtime-options.test.mjs',
  'scripts/security/sec-arch-kafka-acls.test.mjs',
];
const output = 'artifacts/operational-coverage';
const digest = data => createHash('sha256').update(data).digest('hex');

export function validateTestResults(tap) {
  const expected = { tests: 133, pass: 133, fail: 0, cancelled: 0, skipped: 0, todo: 0 };
  for (const [label, count] of Object.entries(expected)) {
    const matches = [...tap.matchAll(new RegExp('^# ' + label + ' (\\d+)\\r?$', 'gm'))];
    assert.deepEqual(matches.map(match => Number(match[1])), [count], 'Unexpected TAP ' + label + ' count');
  }
  return expected;
}

export function validateCoverageTotals(text) {
  const metrics = { line: [0, 0], branch: [0, 0], function: [0, 0] };
  for (const block of text.trimEnd().split(/^end_of_record\r?$/m).slice(0, -1)) {
    const rows = block.trim().split(/\r?\n/);
    const counts = prefix => rows.filter(row => row.startsWith(prefix)).map(row => row.slice(prefix.length));
    const functions = counts('FN:').map(row => row.slice(row.indexOf(',') + 1));
    const hits = counts('FNDA:').map(row => /^(\d+),(.+)$/.exec(row));
    assert.ok(hits.every(Boolean), 'Invalid function count');
    assert.deepEqual(hits.map(row => row[2]).sort(), functions.sort(), 'Function declarations and counts differ');
    const scopes = [
      ['line', 'LF:', 'LH:', counts('DA:').map(row => row.split(',')[1])],
      ['branch', 'BRF:', 'BRH:', counts('BRDA:').map(row => row.split(',')[3])],
      ['function', 'FNF:', 'FNH:', hits.map(row => row[1])],
    ];
    for (const [type, total, covered, values] of scopes) {
      const hit = values.filter(value => Number(value) > 0).length;
      assert.deepEqual(counts(total), [String(values.length)], 'Invalid ' + type + ' total');
      assert.deepEqual(counts(covered), [String(hit)], 'Invalid covered ' + type + ' total');
      metrics[type][0] += hit;
      metrics[type][1] += values.length;
    }
  }
  assert.ok(Object.values(metrics).every(([hit, total]) => hit > 0 && total > hit), 'Expected measured hits and misses');
  return metrics;
}

export function normalizeOperationalLcov(text) {
  const lines = text.replaceAll('\r\n', '\n').replace(/\n$/, '').split('\n');
  const records = new Map();
  let source;
  let rows = [];
  let identities = new Set();
  for (const row of lines) {
    if (row === 'TN:' && !source) continue;
    if (row.startsWith('SF:')) {
      assert.equal(source, undefined, 'Nested LCOV source record');
      source = row.slice(3).replaceAll('\\', '/');
      assert.ok(/^[\w.-]+(?:\/[\w.-]+)*$/.test(source) &&
        !source.split('/').some(part => part === '.' || part === '..'), 'Invalid repository-relative LCOV path');
      assert.ok(!records.has(source), 'Duplicate LCOV source: ' + source);
      continue;
    }
    assert.ok(source, 'LCOV row outside a source record');
    if (row === 'end_of_record') {
      records.set(source, rows.sort());
      source = undefined;
      rows = [];
      identities = new Set();
      continue;
    }
    const line = /^DA:([1-9]\d*),\d+(?:,[\da-fA-F]+)?$/.exec(row);
    const branch = /^BRDA:([1-9]\d*,\d+,\d+),(?:\d+|-)$/.exec(row);
    const functionDefinition = /^FN:([1-9]\d*),(.+)$/.exec(row);
    const functionCount = /^FNDA:\d+,(.+)$/.exec(row);
    const summary = /^(LF|LH|BRF|BRH|FNF|FNH):\d+$/.exec(row);
    assert.ok(line || branch || functionDefinition || functionCount || summary, 'Malformed LCOV row');
    // Keep all function entries. A generated or repeated name alone is not a unique function identity.
    const identity = line ? 'DA:' + line[1] : branch ? 'BRDA:' + branch[1] : summary?.[1];
    if (identity) {
      assert.ok(!identities.has(identity), 'Duplicate LCOV row: ' + identity);
      identities.add(identity);
    }
    rows.push(row);
  }
  assert.ok(!source && records.size > 0, 'Missing or incomplete LCOV source records');
  validateCoverageTotals(text);
  return ['TN:', ...[...records.keys()].sort().flatMap(path =>
    ['SF:' + path, ...records.get(path), 'end_of_record']), ''].join('\n');
}

export function exceededCoverageLimits(coverage, minimum) {
  const names = ['branch', 'function', 'line'];
  assert.ok(minimum && typeof minimum === 'object' && !Array.isArray(minimum), 'Invalid minimum coverage');
  assert.deepEqual(Object.keys(minimum).sort(), names, 'Supply a minimum for each metric');
  for (const name of names) {
    assert.ok(Number.isSafeInteger(minimum[name]) && minimum[name] >= 0 && minimum[name] <= 10_000,
      'Invalid basis-point minimum: ' + name);
    const [hit, total] = coverage[name];
    assert.ok(Number.isSafeInteger(hit) && Number.isSafeInteger(total) && hit >= 0 && hit <= total && total > 0,
      'Missing or invalid coverage: ' + name);
  }
  return names.filter(name => coverage[name][0] * 10_000 < minimum[name] * coverage[name][1]);
}

function captureStatements(root, folder, sources, workers, env) {
  const original = join(folder, 'statements');
  mkdirSync(original);
  const module = pathToFileURL(resolve(root, 'scripts/ci/operational-statements.mjs')).href;
  const stdout = openSync(join(folder, 'statements.tap'), 'wx');
  const stderr = openSync(join(folder, 'statements.stderr'), 'wx');
  const summaryFile = join(folder, 'statements-step-summary.md');
  try {
    const childEnv = { ...env, NODE_OPTIONS: `--import=${module}`, GITHUB_STEP_SUMMARY: summaryFile,
      WAVE0_STATEMENT_DIR: original, WAVE0_STATEMENT_SCOPE: JSON.stringify(sources) };
    delete childEnv.NODE_V8_COVERAGE;
    const child = spawnSync(process.execPath, [
      '--enable-source-maps', '--test', `--test-concurrency=${workers}`, '--test-reporter=tap', ...testFiles,
    ], { cwd: root, env: childEnv, stdio: ['ignore', stdout, stderr], windowsHide: true, timeout: 12 * 60_000 });
    if (child.error) throw child.error;
    assert.equal(child.status, 0, 'Statement coverage cohort failed. See statements.tap and statements.stderr.');
  } finally {
    closeSync(stdout);
    closeSync(stderr);
  }
  validateTestResults(readFileSync(join(folder, 'statements.tap'), 'utf8'));
  const counters = Object.fromEntries(sources.map(source => [source, null]));
  const raw = {};
  for (const name of readdirSync(original).sort()) {
    const bytes = readFileSync(join(original, name));
    raw[name] = digest(bytes);
    for (const [source, file] of Object.entries(JSON.parse(bytes))) {
      assert.ok(Object.hasOwn(counters, source), 'Unexpected instrumented coverage file');
      const previous = counters[source];
      if (!previous) counters[source] = { statementMap: file.statementMap, s: { ...file.s } };
      else {
        assert.deepEqual(previous.statementMap, file.statementMap, 'Statement locations changed between processes');
        assert.deepEqual(Object.keys(previous.s), Object.keys(file.s), 'Statement counter sets changed between processes');
        for (const [id, count] of Object.entries(file.s)) previous.s[id] += count;
      }
    }
  }
  const totals = [0, 0];
  for (const [source, file] of Object.entries(counters)) {
    assert.ok(file && Object.keys(file.s).length, 'Missing statement counters for ' + source);
    const statements = Object.entries(file.statementMap).map(([id, location]) => {
      const count = file.s[id];
      assert.ok(Number.isSafeInteger(count) && count >= 0, 'Invalid statement count');
      totals[0] += Number(count > 0);
      totals[1] += 1;
      return { location, covered: count > 0 };
    });
    counters[source] = statements;
  }
  const semantic = JSON.stringify(counters, null, 2) + '\n';
  writeFileSync(join(folder, 'statements.semantic.json'), semantic, { flag: 'wx' });
  return { totals, raw, semanticSha256: digest(semantic),
    provider: 'istanbul', version: JSON.parse(readFileSync(resolve(root,
      'frontend/node_modules/@vitest/istanbul-lib-instrument/package.json'))).version };
}

function run(limitsFile) {
  const root = realpathSync(new URL('../..', import.meta.url));
  const git = trustedGitExecutable();
  const revision = execFileSync(git, ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  const workers = Number(process.env.WAVE0_COVERAGE_WORKERS ?? 1);
  assert.ok([1, 4].includes(workers), 'Use either 1 or 4 operational coverage workers');
  const repeat = Number(process.env.WAVE0_COVERAGE_REPEAT ?? 1);
  assert.ok([1, 2].includes(repeat), 'Use repeat 1 or 2');
  const npm = process.env.WAVE0_NPM_VERSION ?? null;
  assert.equal(process.version, 'v26.13.1');
  assert.equal(npm, '11.17.0');
  if (process.env.GITHUB_ACTIONS === 'true') assert.equal(revision, process.env.GITHUB_SHA);
  const config = JSON.parse(readOwnedRepositoryText(root, 'scripts/ci/sonar-operational-coverage-tools/c8.json'));
  const report = `${output}/workers-${workers}-repeat-${repeat}/lcov.info`;
  const folder = resolve(root, report, '..');
  mkdirSync(resolve(root, output), { recursive: true });
  mkdirSync(folder);
  const raw = join(folder, 'raw');
  mkdirSync(raw);
  const tapFile = join(folder, 'tests.tap');
  const stderrFile = join(folder, 'tests.stderr');
  // Exercise the same summary-writing path on hosted and disposable local runs.
  // Keep synthetic test summaries out of the real Actions job summary.
  const summaryFile = join(folder, 'cohort-step-summary.md');
  const stdout = openSync(tapFile, 'wx');
  const stderr = openSync(stderrFile, 'wx');
  const cohortEnv = { ...process.env };
  for (const name of ['NODE_OPTIONS', 'NODE_PATH', 'NODE_V8_COVERAGE', 'FORCE_COLOR', 'NODE_DEBUG', 'NODE_DEBUG_NATIVE']) {
    delete cohortEnv[name];
  }
  Object.assign(cohortEnv, { NODE_V8_COVERAGE: raw, GITHUB_STEP_SUMMARY: summaryFile,
    CI: 'true', GITHUB_ACTIONS: 'true', TZ: 'UTC', LC_ALL: 'C', LANG: 'C', NO_COLOR: '1' });
  try {
    const child = spawnSync(process.execPath, [
      '--enable-source-maps', '--test', '--experimental-test-coverage', `--test-concurrency=${workers}`,
      ...config.include.map(path => '--test-coverage-include=' + path),
      '--test-reporter=tap', '--test-reporter-destination=stdout',
      '--test-reporter=lcov', '--test-reporter-destination=' + report, ...testFiles,
    ], {
      cwd: root, env: cohortEnv,
      stdio: ['ignore', stdout, stderr], windowsHide: true, timeout: 12 * 60_000,
    });
    writeFileSync(join(folder, 'test-exit.json'), JSON.stringify({ exit: child.status, signal: child.signal }) + '\n', { flag: 'wx' });
    if (child.error) throw child.error;
    assert.equal(child.status, 0, 'Operational cohort failed. See tests.tap and tests.stderr.');
  } finally {
    closeSync(stdout);
    closeSync(stderr);
  }

  const tap = readFileSync(tapFile);
  const tests = validateTestResults(tap.toString('utf8'));
  const lcov = readOwnedRepositoryText(root, report);
  assert.ok(Buffer.byteLength(lcov) <= 1024 * 1024);
  const sourceMapping = validateNodeCoverage(lcov, { root });
  const sources = lcov.split(/\r?\n/).filter(row => row.startsWith('SF:'))
    .map(row => relative(root, resolve(root, row.slice(3))).replaceAll('\\', '/'));
  assert.deepEqual(sources.sort(), [...config.include].sort(), 'Operational source roster differs');
  const normalized = normalizeOperationalLcov(lcov);
  const coverage = validateCoverageTotals(normalized);
  const minimum = limitsFile ? JSON.parse(readFileSync(limitsFile, 'utf8')) : null;
  const belowMinimum = limitsFile ? exceededCoverageLimits(coverage, minimum) : [];
  writeFileSync(join(folder, 'lcov.normalized.info'), normalized, { flag: 'wx' });
  const rawFiles = readdirSync(raw).filter(name => /^coverage-.*\.json$/.test(name)).sort();
  assert.ok(rawFiles.length > 0, 'Original V8 ranges missing');
  const originals = rawFiles.map(name => readFileSync(join(raw, name)));
  const semantic = JSON.stringify(normalizeV8(root, sources, originals.map(bytes => JSON.parse(bytes))), null, 2) + '\n';
  writeFileSync(join(folder, 'v8.semantic.json'), semantic, { flag: 'wx' });
  const locks = Object.fromEntries(['package-lock.json', 'frontend/package-lock.json'].map(file =>
    [file, digest(readFileSync(resolve(root, file), 'utf8').replaceAll('\r\n', '\n'))]));
  const statements = captureStatements(root, folder, sources, workers, cohortEnv);
  assert.equal(statements.version, '2.1.1', 'Unexpected statement coverage instrumenter');
  const receipt = {
    revision, node: process.version, npm, v8: process.versions.v8, locks,
    runner: 'node:test', provider: 'native-v8', platform: process.platform, workers, repeat,
    run: process.env.GITHUB_RUN_ID ?? null, attempt: process.env.GITHUB_RUN_ATTEMPT ?? null,
    tests, testFiles, sourceMapping, coverage, statements, sources, minimum, belowMinimum,
    qualityStatus: limitsFile ? (belowMinimum.length ? 'FAIL' : 'PASS') : 'NOT_EVALUATED',
    summarySha256: digest(readFileSync(summaryFile)),
    tapSha256: digest(tap), lcovSha256: digest(lcov), normalizedLcovSha256: digest(normalized),
    semanticSha256: digest(semantic),
    raw: Object.fromEntries(rawFiles.map((name, index) => [name, digest(originals[index])])),
  };
  writeFileSync(join(folder, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ revision, platform: process.platform, tests, coverage, lcovSha256: receipt.lcovSha256 }));
  assert.deepEqual(belowMinimum, [], 'Coverage is below the configured minimum');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assert.ok(process.argv.length <= 3, 'Usage: node scripts/ci/run-operational-coverage.mjs [minimum.json]');
  run(process.argv[2]);
}
