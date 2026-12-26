import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { compareCodeUnits, evidenceProjects, identityKey, readBoundedFile, readEvidenceJson, sha256,
  staticSuiteFiles, validateObservation, writeEvidenceJson } from '../../tests/ui/frontend-execution-evidence.mjs';

const manifestFile = new URL('./web-ui-visual-matrix.json', import.meta.url);
const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const playwrightCli = fileURLToPath(new URL('../../node_modules/@playwright/test/cli.js', import.meta.url));
const kinds = ['linux-pixel-assertion', 'layout-assertion-and-capture', 'interaction-assertion'];
const snapshots = /^tests\/ui\/__angular_snapshots__\/linux\/[a-z0-9.-]+\/[a-z0-9.-]+\.png$/;

export function selectMatrixCases(manifest, discoveries) {
  assert.equal(manifest.schemaVersion, 1);
  assert.ok(manifest.cases.length > 0, 'The visual manifest selected no cases');
  const ids = new Set();
  const selectedTests = new Set();
  return manifest.cases.flatMap((entry) => {
    assert.match(entry.id, /^[a-z][a-z0-9-]+$/);
    assert.ok(!ids.has(entry.id), `Repeated manifest case ${entry.id}`);
    ids.add(entry.id);
    assert.ok(staticSuiteFiles.includes(entry.file) && kinds.includes(entry.kind), `Unsupported source for ${entry.id}`);
    assert.ok(entry.kind === 'linux-pixel-assertion' ? snapshots.test(entry.baseline ?? '') : entry.baseline === undefined,
      `Invalid baseline for ${entry.id}`);
    assert.ok(entry.projects.length > 0 && new Set(entry.projects).size === entry.projects.length, `Invalid projects for ${entry.id}`);
    return entry.projects.map((projectName) => {
      assert.ok(evidenceProjects.includes(projectName), `Unsupported project for ${entry.id}`);
      const matches = discoveries.filter((spec) => spec.file === entry.file && spec.title === entry.title
        && spec.projectName === projectName);
      assert.equal(matches.length, 1, `${entry.id} must discover exactly once on ${projectName}`);
      const [{ testIdSha256 }] = matches;
      const identity = { projectName, repeatEachIndex: 0, testIdSha256 };
      assert.ok(!selectedTests.has(identityKey(identity)), `Repeated selected test for ${entry.id}`);
      selectedTests.add(identityKey(identity));
      return { ...entry, identity };
    });
  });
}

function discoveredSpecs(suites, projectName) {
  return suites.flatMap((suite) => [
    ...suite.specs.flatMap((spec) => spec.tests.map((test) => {
      assert.equal(test.projectName, projectName, 'The discovery returned an unrequested project');
      assert.ok(typeof spec.id === 'string' && spec.id.length > 0, 'The discovery is missing a test identity');
      return { projectName, repeatEachIndex: 0, testIdSha256: sha256(spec.id),
        title: spec.title, file: `tests/ui/${spec.file}` };
    })),
    ...discoveredSpecs(suite.suites ?? [], projectName),
  ]);
}

function discover() {
  const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    !/^(?:COGLATAS_|PLAYWRIGHT_|PWDEBUG$)/i.test(name)));
  // Separate JSON discoveries keep the project-specific Playwright test IDs.
  // A single JSON report merges both projects at the source location.
  return evidenceProjects.flatMap((projectName) => {
    const json = JSON.parse(execFileSync(process.execPath, [playwrightCli, 'test', ...staticSuiteFiles,
      `--project=${projectName}`, '--list', '--reporter=json'], {
      cwd: repoRoot, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
      env: { ...cleanEnv, CI: '1', PLAYWRIGHT_BASE_URL: 'http://127.0.0.1:4173' },
      stdio: ['ignore', 'pipe', 'pipe'],
    }));
    assert.equal(json.errors.length, 0, 'Playwright discovery reported errors');
    const result = discoveredSpecs(json.suites, projectName);
    assert.ok(result.length > 0, `Zero cases discovered for ${projectName}`);
    return result;
  });
}

export function summarizeMatrix(manifest, discoveries, observation) {
  const currentIdentities = discoveries.map(identityKey).sort(compareCodeUnits);
  const recordedIdentities = observation.discovery.tests.map(identityKey).sort(compareCodeUnits);
  assert.ok(JSON.stringify(currentIdentities) === JSON.stringify(recordedIdentities),
    'Discovery does not match the full static suite observation');
  const recorded = new Map(observation.discovery.tests.map((entry) => [identityKey(entry), entry]));
  const results = new Map(observation.execution.tests.map((entry) => [identityKey(entry), entry]));
  const cases = selectMatrixCases(manifest, discoveries).map(({ projects, identity, ...entry }) => {
    const expected = recorded.get(identityKey(identity));
    const result = results.get(identityKey(identity));
    assert.ok(expected && result, `Missing execution result for ${entry.id}`);
    const attempts = result.attempts.map(({ retry, status, expectedStatus, skipReasonSha256s }) =>
      ({ retry, status, expectedStatus, skipReasonCount: skipReasonSha256s.length }));
    const [first] = attempts;
    const firstAttemptPassed = expected.declaredExpectedStatus === 'passed' &&
      expected.declaredSkipReasonSha256s.length === 0 && result.finalExpectedStatus === 'passed' &&
      result.outcome === 'expected' && attempts.length === 1 && first?.retry === 0 &&
      first.status === 'passed' && first.expectedStatus === 'passed' && first.skipReasonCount === 0;
    return { ...entry, projectName: identity.projectName, firstAttemptPassed, attempts };
  });
  return {
    passed: observation.execution.status === 'passed' && observation.execution.processExitCode === 0 &&
      observation.execution.globalErrorCount === 0 && cases.every((entry) => entry.firstAttemptPassed),
    cases,
  };
}

function baselineDigests(manifest) {
  return Object.fromEntries(manifest.cases.filter(({ kind }) => kind === 'linux-pixel-assertion')
    .map(({ baseline }) => [baseline, sha256(readBoundedFile(resolve(repoRoot, baseline)))]));
}

function verifyStoryReferences(manifest) {
  for (const { file, exports } of manifest.storybookReview) {
    assert.match(file, /^frontend\/src\/(?:[a-z0-9.-]+\/)*[a-z0-9.-]+\.stories\.ts$/);
    const source = readBoundedFile(resolve(repoRoot, file)).toString('utf8');
    for (const name of exports) {
      assert.match(name, /^[A-Z][a-zA-Z0-9]+$/);
      assert.match(source, new RegExp(`\\bexport const ${name}\\s*:`), `Missing Storybook export ${name}`);
    }
  }
}

function revision(requireClean) {
  const git = (...args) => execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  if (requireClean) assert.equal(git('status', '--porcelain', '--untracked-files=no'), '', 'Use an exact clean tracked checkout');
  return git('rev-parse', 'HEAD');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [mode, input, runId, runAttempt, jobKey, output, ...extra] = process.argv.slice(2);
    const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
    verifyStoryReferences(manifest);
    if (mode === 'discover' && !input) {
      const selected = selectMatrixCases(manifest, discover());
      console.log(JSON.stringify({ purpose: 'discovery-only', sourceSha: revision(false), selected: selected.length,
        cases: selected.map(({ id, identity }) => ({ id, project: identity.projectName })),
        baselineDigests: baselineDigests(manifest), openCoverage: manifest.openCoverage }, null, 2));
    } else if (mode === 'summarize' && input && runId && runAttempt && jobKey && output && !extra.length) {
      const sourceSha = revision(true);
      const expected = { sourceSha, frontendBuildSha: sourceSha, runId, runAttempt: Number(runAttempt), jobKey };
      const raw = readEvidenceJson(resolve(input));
      const observation = validateObservation(raw, expected, raw.settings.workers);
      const summary = summarizeMatrix(manifest, discover(), observation);
      assert.equal(revision(true), sourceSha, 'The revision changed during collection');
      writeEvidenceJson(resolve(output), { schemaVersion: 1, purpose: 'static-observation-only', ...expected,
        ...summary, baselineDigests: baselineDigests(manifest), storybookReview: manifest.storybookReview,
        openCoverage: manifest.openCoverage });
      process.exitCode = Number(!summary.passed);
    } else {
      throw new Error('Usage: check-web-ui-visual-matrix.mjs discover or summarize <observation.json> <run-id> <attempt> <job-key> <output.json>');
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
