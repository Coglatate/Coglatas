import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { staticSuiteFiles } from './frontend-execution-evidence.mjs';
import { groupKeyboardByteLimit, groupKeyboardInputDirectory, validateGroupKeyboardObservation } from './helpers/group-keyboard-observation.mjs';
import { searchDrawerByteLimit, searchDrawerInputDirectory, validateSearchDrawerObservation } from './helpers/search-drawer-observation.mjs';

const files = mkdtempSync(join(tmpdir(), 'coglatas-static-parity-'));
const cli = fileURLToPath(new URL('../../node_modules/@playwright/test/cli.js', import.meta.url));
const observers = [
  [groupKeyboardInputDirectory, groupKeyboardByteLimit, validateGroupKeyboardObservation],
  [searchDrawerInputDirectory, searchDrawerByteLimit, validateSearchDrawerObservation],
];
const desktop = 'chromium-desktop';
const mobile = 'chromium-mobile';
const audit = 'angular-smoke.spec.ts';
const search = 'message-search-filters.spec.ts';
const mobileSearch = 'Issues #355/#359/#367 use the 320px mobile drawer as their representative responsive acceptance flow.';
const desktopSearch = 'This check covers the always-expanded desktop controls.';
const navigation = 'Issue #351 is a mobile hierarchy and software-keyboard acceptance flow.';
const profileSkips = [
  [audit, mobile, 'keeps the audit header fixed and restores bounded AG scroll context after drawer close',
    'The desktop grid is replaced by the mobile audit list.'],
  [audit, mobile, 'keeps the audit detail action keyboard-accessible through the flagged Syncfusion adapter',
    'The mobile Audit route uses the audited card list.'],
  [audit, mobile, 'collects a cancellation reason before a pointer drag submits the canonical move',
    'Pointer drag remediation is covered by the desktop browser project.'],
  ['message-follow-ups.spec.ts', desktop,
    'saves work independently, jumps to the exact Message, and completes accessibly without a read mutation',
    'Issue #368 uses the 320px saved-message workflow as its representative flow.'],
  ['message-mobile-navigation.spec.ts', desktop, 'opens detail at the top and restores the Message list scroll position on Back', navigation],
  ['message-mobile-navigation.spec.ts', desktop, 'keeps the composer input and Send reachable in a keyboard-sized viewport', navigation],
  ['message-mobile-navigation.spec.ts', desktop, 'matches the AppShell mobile boundary and preserves desktop split-view scroll', navigation],
  [search, desktop, 'keeps search and removable filters keyboard-accessible at 320px without accessibility violations', mobileSearch],
  [search, desktop, 'keeps advanced filters private, keyboard-contained, and canonical at 320px', mobileSearch],
  [search, mobile, 'keeps search and quick filters expanded on desktop', desktopSearch],
  [search, mobile, 'uses the next local midnight across a daylight-saving transition', desktopSearch],
];
const profile = ({ file, projectId, title }) => JSON.stringify([file, projectId, title]);
const expectedProfileSkips = new Map(profileSkips.map(([file, projectId, title, reason]) =>
  [profile({ file, projectId, title }), reason]));
let observationRoot;
const workers = 2;
const lanes = ['full', 'shard-1', 'shard-2'];
const provenance = [process.env.CANDIDATE_SHA, process.env.GITHUB_RUN_ID,
  process.env.GITHUB_RUN_ATTEMPT, process.env.FRONTEND_SHA, process.platform, workers];
const env = {
  ...process.env,
  CI: 'true',
  PLAYWRIGHT_SKIP_BUILD: '1',
  COGLATAS_FRONTEND_EXECUTION_EVIDENCE: '0',
  COGLATAS_PUBLIC_HTTPS_SMOKE: '0',
};

function* cases(suites, ancestors = []) {
  for (const suite of suites) {
    const titles = [...ancestors, suite.title];
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) {
        // A JSON spec ID can change when a shard omits the first project for a spec.
        const id = [test.projectId, spec.file, titles, spec.title, spec.line, spec.column];
        yield [JSON.stringify(id), { ...test, file: spec.file, title: spec.title }];
      }
    }
    yield* cases(suite.suites ?? [], titles);
  }
}

function collectObservationState(lane, destination) {
  for (const [directory, byteLimit, validate] of observers) {
    if (!existsSync(directory)) continue;
    const archived = join(destination, directory.split('/').at(-1));
    renameSync(directory, archived);
    for (const entry of readdirSync(archived, { withFileTypes: true })) {
      if (!entry.isFile() || !/^[a-z-]+-attempt-[0-2]\.json$/.test(entry.name)) {
        throw new Error('Unexpected browser observer output.');
      }
      const path = join(archived, entry.name);
      if (statSync(path).size > byteLimit) throw new Error('Browser observer output exceeded its size limit.');
      const observation = validate(JSON.parse(readFileSync(path, 'utf8')));
      console.log(JSON.stringify({ lane, observer: directory.split('/').at(-1), profile: observation.profile,
        attempt: observation.attempt, bodyOutcome: observation.bodyOutcome, captureState: observation.captureState,
        events: observation.events.length, truncated: observation.truncated }));
    }
  }
}

function run(name, command, args) {
  const report = join(files, name + '.json');
  const start = performance.now();
  const result = spawnSync(process.execPath, [command, ...args, '--reporter=json', '--workers=' + workers], {
    env: { ...env, PLAYWRIGHT_JSON_OUTPUT_FILE: report },
    stdio: 'ignore', timeout: 20 * 60 * 1000, killSignal: 'SIGKILL',
  });
  const elapsedMs = Math.round(performance.now() - start);
  const discovery = args.includes('--list');
  console.log(JSON.stringify({ lane: name, workers, elapsedMs, exit: result.status }));
  if (!discovery) {
    const archived = join(observationRoot, name);
    mkdirSync(archived, { mode: 0o700 });
    collectObservationState(name, archived);
  }
  if (result.error || result.status !== 0) throw new Error('Static browser trial failed in ' + name);
  const output = JSON.parse(readFileSync(report, 'utf8'));
  if (output.errors.length !== 0) throw new Error('Static browser reporter returned errors in ' + name);
  const records = [...cases(output.suites)];
  const indexed = new Map(records);
  assert.ok(indexed.size > 0 && records.length === indexed.size);
  if (!discovery) {
    const retried = records.filter(([, test]) => test.results.some(result => result.retry > 0));
    const firstAttemptCounts = Object.create(null);
    for (const [, test] of records) {
      const status = test.results[0]?.status ?? 'missing';
      firstAttemptCounts[status] = (firstAttemptCounts[status] ?? 0) + 1;
    }
    const retryCases = retried.map(([id, test]) => {
      const location = test.results[0].errorLocation;
      const sourceLine = location && resolve(location.file) === resolve(output.config.rootDir, test.file)
        && Number.isSafeInteger(location.line) && location.line > 0 ? location.line : null;
      return { digest: createHash('sha256').update(id).digest('hex'), sourceLine };
    }).sort((left, right) => left.digest.localeCompare(right.digest)).slice(0, 8);
    console.log(JSON.stringify({ lane: name, cases: records.length, firstAttemptCounts, retried: retried.length, retryCases }));
  }
  return { records: indexed, elapsedMs };
}

const outcome = test => {
  assert.ok(Array.isArray(test.results), 'Expected a browser result array.');
  assert.equal(test.results.length, 1);
  const result = test.results[0];
  assert.equal(result.retry, 0);
  assert.ok(['passed', 'skipped'].includes(result.status));
  const disposition = result.status === 'passed' ? 'expected' : 'skipped';
  assert.ok(result.status === test.expectedStatus && test.status === disposition,
    'Execution contradicts the expected disposition.');
  return JSON.stringify([test.expectedStatus, result.status, test.status]);
};

function prepareObservers() {
  if (observers.some(([directory]) => existsSync(directory))) {
    throw new Error('Browser observer output must be absent before the trial starts.');
  }
  mkdirSync('artifacts', { recursive: true });
  observationRoot = mkdtempSync(join('artifacts', 'playwright-shard-parity-'));
}

function execute(lane, args = []) {
  return run(lane, 'tests/ui/run-angular-playwright.mjs', args);
}

function discover(lane, args = []) {
  return run('discover-' + lane, cli, ['test', ...staticSuiteFiles, '--list', ...args]).records;
}

function compare(discovered, full, first, second) {
  for (const test of discovered.values()) {
    if (expectedProfileSkips.has(profile(test)) && test.expectedStatus !== 'passed') {
      throw new Error('Explicit browser profile exclusions must be runnable at native discovery.');
    }
  }
  if (full.size !== discovered.size || first.size + second.size !== full.size) {
    throw new Error('Native browser roster counts differ.');
  }
  for (const [id, test] of full) {
    const expectedStatus = discovered.get(id)?.expectedStatus;
    const caseDigest = createHash('sha256').update(id).digest('hex');
    if (expectedStatus === undefined || first.has(id) === second.has(id)) {
      throw new Error('Native browser roster or outcomes differ. Case membership mismatch: ' + caseDigest);
    }
    const shardTest = first.get(id) ?? second.get(id);
    const skipReason = expectedProfileSkips.get(profile(discovered.get(id)));
    if (skipReason === undefined) {
      if (test.expectedStatus !== expectedStatus || shardTest.expectedStatus !== expectedStatus) {
        throw new Error('Native browser roster or outcomes differ. Discovery disposition mismatch: ' + caseDigest);
      }
    } else {
      for (const execution of [test, shardTest]) {
        const skips = execution.results[0]?.annotations?.filter(annotation => annotation.type === 'skip') ?? [];
        if (execution.expectedStatus !== 'skipped' || skips.length !== 1 || skips[0].description !== skipReason) {
          throw new Error('Native browser roster or outcomes differ. Profile exclusion mismatch: ' + caseDigest);
        }
      }
    }
    if (outcome(test) !== outcome(shardTest)) {
      throw new Error('Native browser roster or outcomes differ. Full and shard execution mismatch: ' + caseDigest);
    }
  }
  assert.ok([...full.values()].some(test => test.results[0].status === 'passed'),
    'No browser case executed successfully.');
  const digest = createHash('sha256').update(JSON.stringify([...full].map(([id, test]) =>
    [id, outcome(test)]).sort())).digest('hex');
  console.log(JSON.stringify({ discovery: discovered.size, full: full.size,
    shards: [first.size, second.size], outcomeSha256: digest }));
}

function writeLane(lane, path) {
  const [source, runId, attempt, frontend] = provenance;
  assert.match(source ?? '', /^[a-f0-9]{40}$/);
  assert.match(frontend ?? '', /^[a-f0-9]{64}$/);
  assert.match(runId ?? '', /^[1-9][0-9]*$/);
  assert.match(attempt ?? '', /^[1-9][0-9]*$/);
  assert.ok(lanes.includes(lane) && path);
  const args = lane === 'full' ? [] : ['--shard=' + (lanes.indexOf(lane)) + '/2'];
  const discovered = discover(lane, args);
  const { records, elapsedMs } = execute(lane, args);
  const discovery = Array.from(discovered, ([id, { file, projectId, title, expectedStatus }]) =>
    [id, { file, projectId, title, expectedStatus }]);
  const cases = Array.from(records, ([id, test]) => [id, {
    status: test.status,
    expectedStatus: test.expectedStatus,
    results: test.results.map(({ retry, status, annotations }) => ({
      retry,
      status,
      annotations: annotations?.filter(({ type }) => type === 'skip').map(({ type, description }) => ({
        type, description: expectedProfileSkips.get(profile(test)) === description ? description : null,
      })),
    })),
  }]);
  writeFileSync(path, JSON.stringify({ provenance, lane, elapsedMs, discovery, cases }), { flag: 'wx' });
}

function readLane(root, lane) {
  const data = JSON.parse(readFileSync(join(root, lane, 'evidence.json'), 'utf8'));
  assert.equal(data.lane, lane);
  assert.ok(Number.isSafeInteger(data.elapsedMs) && data.elapsedMs > 0);
  const discovered = new Map(data.discovery);
  const records = new Map(data.cases);
  assert.ok(discovered.size > 0, 'Empty browser discovery.');
  assert.equal(discovered.size, data.discovery.length, 'Duplicate discovery identity.');
  assert.equal(records.size, data.cases.length, 'Duplicate execution identity.');
  assert.equal(records.size, discovered.size, 'Discovery and execution roster sizes differ.');
  for (const id of records.keys()) {
    assert.ok(discovered.has(id), 'Execution identity absent from native lane discovery.');
  }
  return { ...data, discovered, records };
}

try {
  const [mode, laneOrRoot, path] = process.argv.slice(2);
  if (mode === 'compare') {
    const [full, first, second] = lanes.map(lane => readLane(laneOrRoot, lane));
    const [source, runId, attempt, frontend, platform, laneWorkers] = full.provenance;
    assert.match(frontend, /^[a-f0-9]{64}$/);
    if (provenance[3] !== undefined) assert.equal(frontend, provenance[3], 'Unexpected frontend digest.');
    assert.deepEqual([source, runId, attempt, platform, laneWorkers],
      [provenance[0], provenance[1], provenance[2], process.platform, workers]);
    for (const shard of [first, second]) {
      assert.deepEqual(shard.provenance, full.provenance, 'Browser artifact provenance differs.');
      for (const [id, test] of shard.discovered) {
        assert.equal(test.expectedStatus, full.discovered.get(id)?.expectedStatus, 'Shard discovery disposition differs.');
      }
    }
    compare(full.discovered, full.records, first.records, second.records);
    console.log(JSON.stringify({
      fullExecutionMs: full.elapsedMs,
      longestShardExecutionMs: Math.max(first.elapsedMs, second.elapsedMs),
      aggregateShardExecutionMs: first.elapsedMs + second.elapsedMs,
    }));
  } else {
    prepareObservers();
    if (mode === 'lane') {
      writeLane(laneOrRoot, path);
    } else {
      assert.equal(mode, undefined);
      compare(discover('full'), execute('full').records,
        execute('shard-1', ['--shard=1/2']).records, execute('shard-2', ['--shard=2/2']).records);
    }
  }
} finally {
  rmSync(files, { recursive: true, force: true });
  if (observationRoot) rmSync(observationRoot, { recursive: true, force: true });
}
