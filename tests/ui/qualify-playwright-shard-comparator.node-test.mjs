import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const scriptRoot = fileURLToPath(new URL('.', import.meta.url));
const dependencies = fileURLToPath(new URL('../../node_modules', import.meta.url));

test('native shard comparison preserves audited skips and isolates repeatable observer names', () => {
  const fixture = mkdtempSync(join(tmpdir(), 'coglatas-shard-comparator-control-'));
  const scripts = join(fixture, 'tests', 'ui');
  try {
    mkdirSync(join(scripts, 'helpers'), { recursive: true });
    symlinkSync(dependencies, join(fixture, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
    for (const file of [
      'qualify-playwright-shard-browser-parity.mjs',
      'helpers/group-keyboard-observation.mjs',
      'helpers/search-drawer-observation.mjs',
    ]) copyFileSync(join(scriptRoot, file), join(scripts, file));

    writeFileSync(join(scripts, 'frontend-execution-evidence.mjs'),
      "export const staticSuiteFiles = ['angular-smoke.spec.ts'];\n");
    writeFileSync(join(scripts, 'run-angular-playwright.mjs'), [
      "import { spawnSync } from 'node:child_process';",
      "const result = spawnSync(process.execPath, ['node_modules/@playwright/test/cli.js', 'test',",
      "  'angular-smoke.spec.ts', ...process.argv.slice(2)], { stdio: 'inherit' });",
      'process.exitCode = result.status ?? 1;',
    ].join('\n'));
    writeFileSync(join(fixture, 'playwright.config.cjs'), [
      'module.exports = { testDir: ".", fullyParallel: true, retries: 1,',
      '  projects: [{ name: "chromium-desktop" }, { name: "chromium-mobile" }] };',
    ].join('\n'));
    writeFileSync(join(fixture, 'angular-smoke.spec.ts'), [
      "import { test } from '@playwright/test';",
      "import { mkdirSync, writeFileSync } from 'node:fs';",
      "test('keeps the audit header fixed and restores bounded AG scroll context after drawer close', ({}, info) => {",
      "  const reason = process.env.COGLATAS_SHARD_FIXTURE === 'reason' ? 'unexpected reason'",
      "    : 'The desktop grid is replaced by the mobile audit list.';",
      "  test.skip(info.project.name === 'chromium-mobile', reason);",
      '});',
      "test('independent case still must run', ({}, info) => {",
      "  test.skip(process.env.COGLATAS_SHARD_FIXTURE === 'unknown', 'unexpected dynamic skip');",
      "  if (process.env.COGLATAS_SHARD_FIXTURE === 'retry' && info.retry === 0) throw new Error('controlled failure');",
      "  const directory = 'artifacts/group-keyboard-observation';",
      '  mkdirSync(directory, { recursive: true });',
      '  writeFileSync(directory + "/" + info.project.name + "-attempt-" + info.retry + ".json", JSON.stringify({',
      "    schemaVersion: 2, scope: 'MOCKED_UI_KEYBOARD_OBSERVATION_ONLY', profile: info.project.name,",
      "    attempt: info.retry, bodyOutcome: 'COMPLETED', captureState: 'CAPTURED', events: [],",
      "    truncated: false, classification: 'INCOMPLETE',",
      "  }), { flag: 'wx' });",
      '});',
    ].join('\n'));

    const controls = [
      ['known', 0, /"full":4,"shards":\[2,2\],"outcomeSha256":/],
      ['reason', 1, /Profile exclusion mismatch:/],
      ['unknown', 1, /Discovery disposition mismatch:/],
      ['retry', 1, /"sourceLine":[1-9][0-9]*/],
    ];
    for (const [kind, status, pattern] of controls) {
      const result = spawnSync(process.execPath, [join(scripts, 'qualify-playwright-shard-browser-parity.mjs')], {
        cwd: fixture,
        env: { ...process.env, COGLATAS_SHARD_FIXTURE: kind },
        encoding: 'utf8',
        timeout: 45_000,
      });
      assert.ifError(result.error);
      const output = result.stdout + result.stderr;
      assert.equal(result.status, status, output);
      assert.match(output, pattern);
      if (kind === 'retry') {
        assert.match(output, /"retried":[1-9]/);
        assert.doesNotMatch(output, /controlled failure/);
      } else {
        assert.doesNotMatch(output, /"retried":[1-9]/);
      }
    }

    const evidence = join(fixture, 'evidence');
    const env = { ...process.env, COGLATAS_SHARD_FIXTURE: 'known', CANDIDATE_SHA: 'a'.repeat(40),
      FRONTEND_SHA: 'b'.repeat(64), GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '1' };
    const trial = (...args) => spawnSync(process.execPath, [join(scripts, 'qualify-playwright-shard-browser-parity.mjs'), ...args], {
      cwd: fixture, env, encoding: 'utf8', timeout: 45_000,
    });
    for (const lane of ['full', 'shard-1', 'shard-2']) {
      const directory = join(evidence, lane);
      mkdirSync(directory, { recursive: true });
      const run = trial('lane', lane, join(directory, 'evidence.json'));
      assert.ifError(run.error);
      assert.equal(run.status, 0, run.stdout + run.stderr);
    }
    const compared = trial('compare', evidence);
    assert.ifError(compared.error);
    assert.equal(compared.status, 0, compared.stdout + compared.stderr);
    assert.match(compared.stdout, /"full":4,"shards":\[2,2\]/);
    env.GITHUB_RUN_ATTEMPT = '2';
    const wrongAttempt = trial('compare', evidence);
    assert.ifError(wrongAttempt.error);
    assert.equal(wrongAttempt.status, 1, wrongAttempt.stdout + wrongAttempt.stderr);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

test('downloaded shard receipts require nonempty discovery and consistent outcomes', () => {
  const root = mkdtempSync(join(tmpdir(), 'coglatas-downloaded-rosters-'));
  try {
    const env = { ...process.env, CANDIDATE_SHA: 'a'.repeat(40), GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '1', FRONTEND_SHA: 'b'.repeat(64) };
    const provenance = [env.CANDIDATE_SHA, '123', '1', 'b'.repeat(64), process.platform, 2];
    const lanes = ['full', 'shard-1', 'shard-2'];
    for (const lane of lanes) mkdirSync(join(root, lane));
    const trial = (rosters, status = 'passed', expectedStatus = 'passed', change = () => {}) => {
      lanes.forEach((lane, index) => {
        const records = rosters[index].map(title => {
          const file = 'angular-smoke.spec.ts';
          const projectId = 'chromium-desktop';
          const id = JSON.stringify([projectId, file, [], title, 1, 1]);
          return { id, file, projectId, title };
        });
        const discovery = records.map(({ id, ...details }) => [id, { ...details, expectedStatus }]);
        const cases = records.map(({ id }) => [id, {
          expectedStatus, status: status === 'passed' ? 'expected' : 'skipped', results: [{ retry: 0, status }],
        }]);
        for (const [, execution] of cases) change(execution);
        writeFileSync(join(root, lane, 'evidence.json'), JSON.stringify({
          provenance, lane, elapsedMs: 10, discovery, cases,
        }));
      });
      const run = spawnSync(process.execPath,
        [join(scriptRoot, 'qualify-playwright-shard-browser-parity.mjs'), 'compare', root],
        { cwd: root, env, encoding: 'utf8', timeout: 15_000 });
      assert.ifError(run.error);
      return run;
    };
    const balanced = [['one', 'two'], ['one'], ['two']];
    const valid = trial(balanced);
    assert.equal(valid.status, 0, valid.stderr);
    assert.match(valid.stdout, /"full":2,"shards":\[1,1\]/);
    const rejected = (run, reason) => {
      assert.equal(run.status, 1, run.stdout + run.stderr);
      assert.match(run.stderr, reason);
    };
    rejected(trial([[], [], []]), /Empty browser discovery/);
    rejected(trial([['one'], ['one'], []]), /Empty browser discovery/);
    rejected(trial(balanced, 'skipped'), /Execution contradicts the expected disposition/);
    rejected(trial(balanced, 'passed', 'skipped'), /Execution contradicts the expected disposition/);
    rejected(trial(balanced, 'skipped', 'skipped'), /No browser case executed successfully/);
    rejected(trial(balanced, 'passed', 'passed', execution => {
      execution.status = 'skipped';
    }), /Execution contradicts the expected disposition/);
    rejected(trial(balanced, 'passed', 'passed', execution => {
      execution.results = { 0: execution.results[0], length: 1 };
    }), /Expected a browser result array/);
    env.FRONTEND_SHA = 'c'.repeat(64);
    rejected(trial(balanced), /Unexpected frontend digest/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
