import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { staticSuiteFiles } from './frontend-execution-evidence.mjs';
import { groupKeyboardByteLimit, groupKeyboardInputDirectory, validateGroupKeyboardObservation } from './helpers/group-keyboard-observation.mjs';
import { searchDrawerByteLimit, searchDrawerInputDirectory, validateSearchDrawerObservation } from './helpers/search-drawer-observation.mjs';

const files = mkdtempSync(join(tmpdir(), 'coglatas-static-parity-'));
const cli = fileURLToPath(new URL('../../node_modules/@playwright/test/cli.js', import.meta.url));
const observers = [
  [groupKeyboardByteLimit, groupKeyboardInputDirectory, validateGroupKeyboardObservation],
  [searchDrawerByteLimit, searchDrawerInputDirectory, validateSearchDrawerObservation],
];
let observationRoot;
const workers = 2;
const env = {
  ...process.env,
  CI: 'true',
  PLAYWRIGHT_SKIP_BUILD: '1',
  COGLATAS_FRONTEND_EXECUTION_EVIDENCE: '0',
  COGLATAS_PUBLIC_HTTPS_SMOKE: '0',
};

function* cases(suites) {
  for (const suite of suites) {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) {
        yield [JSON.stringify([test.projectId, spec.id]), test];
      }
    }
    yield* cases(suite.suites ?? []);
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
  console.log(JSON.stringify({ lane: name, workers, seconds: Math.round((performance.now() - start) / 1000), exit: result.status }));
  if (name !== 'discover') {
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
  if (name !== 'discover') {
    const retried = records.filter(([, test]) => test.results.some(result => result.retry > 0));
    const firstAttemptCounts = Object.create(null);
    for (const [, test] of records) {
      const status = test.results[0]?.status ?? 'missing';
      firstAttemptCounts[status] = (firstAttemptCounts[status] ?? 0) + 1;
    }
    console.log(JSON.stringify({
      lane: name, cases: records.length, firstAttemptCounts, retried: retried.length,
      retryCaseDigests: retried.map(([id]) => createHash('sha256').update(id).digest('hex')).sort().slice(0, 8),
    }));
  }
  return indexed;
}

const outcome = test => {
  assert.equal(test.results.length, 1);
  const result = test.results[0];
  assert.equal(result.retry, 0);
  assert.ok(['passed', 'skipped'].includes(result.status));
  assert.ok(['expected', 'skipped'].includes(test.status));
  return JSON.stringify([test.expectedStatus, result.status, test.status]);
};

try {
  if (observers.some(([directory]) => existsSync(directory))) {
    throw new Error('Browser observer output must be absent before the trial starts.');
  }
  mkdirSync('artifacts', { recursive: true });
  observationRoot = mkdtempSync(join('artifacts', 'playwright-shard-parity-'));
  const discovered = run('discover', cli, ['test', ...staticSuiteFiles, '--list']);
  const runner = 'tests/ui/run-angular-playwright.mjs';
  const full = run('full', runner, []);
  const first = run('shard-1', runner, ['--shard=1/2']);
  const second = run('shard-2', runner, ['--shard=2/2']);
  if (full.size !== discovered.size || first.size + second.size !== full.size) {
    throw new Error('Native browser roster counts differ.');
  }
  for (const [id, test] of full) {
    const expectedStatus = discovered.get(id)?.expectedStatus;
    const caseDigest = createHash('sha256').update(id).digest('hex');
    if (expectedStatus === undefined || first.has(id) === second.has(id)) {
      throw new Error('Native browser roster or outcomes differ. Case membership mismatch: ' + caseDigest);
    }
    if (test.expectedStatus !== expectedStatus) {
      throw new Error('Native browser roster or outcomes differ. Discovery disposition mismatch: ' + caseDigest);
    }
    if (outcome(test) !== outcome(first.get(id) ?? second.get(id))) {
      throw new Error('Native browser roster or outcomes differ. Full and shard execution mismatch: ' + caseDigest);
    }
  }
  const digest = createHash('sha256').update(JSON.stringify([...full].map(([id, test]) =>
    [id, outcome(test)]).sort())).digest('hex');
  console.log(JSON.stringify({ discovery: discovered.size, full: full.size,
    shards: [first.size, second.size], outcomeSha256: digest }));
} finally {
  rmSync(files, { recursive: true, force: true });
  if (observationRoot) rmSync(observationRoot, { recursive: true, force: true });
}
