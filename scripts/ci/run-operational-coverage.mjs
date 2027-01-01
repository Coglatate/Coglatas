import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readOwnedRepositoryText, trustedGitExecutable, validateNodeCoverage } from './verify-sonar-node-coverage.mjs';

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
  for (const block of text.trimEnd().split('end_of_record').slice(0, -1)) {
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

function run() {
  const root = realpathSync(new URL('../..', import.meta.url));
  const git = trustedGitExecutable();
  const revision = execFileSync(git, ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  if (process.env.GITHUB_ACTIONS === 'true') assert.equal(revision, process.env.GITHUB_SHA);
  const config = JSON.parse(readOwnedRepositoryText(root, 'scripts/ci/sonar-operational-coverage-tools/c8.json'));
  const report = output + '/lcov.info';
  const folder = resolve(root, output);
  mkdirSync(resolve(root, 'artifacts'), { recursive: true });
  mkdirSync(folder);
  const raw = join(folder, 'raw');
  mkdirSync(raw);
  const tapFile = join(folder, 'tests.tap');
  const stderrFile = join(folder, 'tests.stderr');
  const stdout = openSync(tapFile, 'wx');
  const stderr = openSync(stderrFile, 'wx');
  try {
    const child = spawnSync(process.execPath, [
      '--enable-source-maps', '--test', '--experimental-test-coverage', '--test-concurrency=1',
      ...config.include.map(path => '--test-coverage-include=' + path),
      '--test-reporter=tap', '--test-reporter-destination=stdout',
      '--test-reporter=lcov', '--test-reporter-destination=' + report, ...testFiles,
    ], {
      cwd: root, env: { ...process.env, NODE_V8_COVERAGE: raw },
      stdio: ['ignore', stdout, stderr], windowsHide: true,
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
  const coverage = validateCoverageTotals(lcov);
  const rawFiles = readdirSync(raw).filter(name => /^coverage-.*\.json$/.test(name));
  assert.ok(rawFiles.length > 0, 'Original V8 ranges missing');
  const receipt = {
    revision, node: process.version, platform: process.platform, workers: 1,
    run: process.env.GITHUB_RUN_ID ?? null, attempt: process.env.GITHUB_RUN_ATTEMPT ?? null,
    tests, testFiles, sourceMapping, coverage, sources,
    tapSha256: digest(tap), lcovSha256: digest(lcov),
    raw: Object.fromEntries(rawFiles.sort().map(name => [name, digest(readFileSync(join(raw, name)))])),
  };
  writeFileSync(join(folder, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ revision, platform: process.platform, tests, coverage, lcovSha256: receipt.lcovSha256 }));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) run();
