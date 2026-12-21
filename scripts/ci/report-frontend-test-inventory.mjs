import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

function indexTests(tests) {
  const rows = new Map();
  for (const test of tests) {
    const key = JSON.stringify([test.projectName, test.testIdSha256, test.repeatEachIndex]);
    if (rows.has(key)) throw new Error('Duplicate test identity');
    rows.set(key, test);
  }
  return rows;
}

export function reportFrontendInventory(observation) {
  if (observation.schemaVersion !== 1 || observation.scope !== 'STATIC_ANGULAR_FULL_SUITE') {
    throw new Error('Unsupported frontend observation');
  }
  const selected = indexTests(observation.discovery.tests);
  const results = indexTests(observation.execution.tests);
  const unselected = [...results.keys()].filter(key => !selected.has(key));
  const projects = Object.create(null);
  const unresolved = [];
  const skipEvidence = [];
  const observations = [];
  for (const [key, test] of selected) {
    const project = projects[test.projectName] ??= {
      selected: 0, missing: 0, skipped: 0, runtimeOnlySkips: 0, interrupted: 0, firstFailure: 0,
      retryRecovery: 0, unexpected: 0, firstAttemptMs: 0, retryMs: 0,
    };
    project.selected++;
    const result = results.get(key);
    const attempts = result?.attempts ?? [];
    if (attempts.length === 0) {
      project.missing++;
      unresolved.push(key);
      observations.push({ key, statuses: [], expected: [] });
      continue;
    }
    const first = attempts[0];
    let retry = 0;
    for (const attempt of attempts) {
      if (attempt.retry !== retry++ || !Number.isFinite(attempt.durationMs) || attempt.durationMs < 0) {
        throw new Error('Invalid test attempt evidence');
      }
    }
    project.firstAttemptMs += first.durationMs;
    project.retryMs += attempts.slice(1).reduce((sum, attempt) => sum + attempt.durationMs, 0);
    const last = attempts.at(-1);
    observations.push({
      key,
      statuses: attempts.map(attempt => attempt.status),
      expected: attempts.map(attempt => attempt.expectedStatus),
    });
    if (last.status === 'skipped') {
      project.skipped++;
      const declared = test.declaredSkipReasonSha256s;
      const runtime = last.skipReasonSha256s ?? [];
      if (declared.length === 0 && runtime.length > 0) project.runtimeOnlySkips++;
      skipEvidence.push({
        testIdSha256: test.testIdSha256, projectName: test.projectName,
        repeatEachIndex: test.repeatEachIndex, declared, runtime,
        expectedAtExecution: last.expectedStatus === 'skipped' && result.finalExpectedStatus === 'skipped',
      });
    }
    if (attempts.some(attempt => attempt.status === 'interrupted')) project.interrupted++;
    if (['failed', 'timedOut'].includes(first.status) && first.status !== first.expectedStatus) {
      project.firstFailure++;
      if (last.status === 'passed') project.retryRecovery++;
    }
    if (result.outcome === 'unexpected') project.unexpected++;
    const skip = last.status === 'skipped' ? skipEvidence.at(-1) : null;
    if (skip
      ? !skip.expectedAtExecution || skip.runtime.length === 0
      : last.status !== test.declaredExpectedStatus) {
      unresolved.push(key);
    }
  }
  return {
    sourceSha: observation.sourceSha, runId: observation.runId, runAttempt: observation.runAttempt,
    jobKey: observation.jobKey, processExitCode: observation.execution.processExitCode,
    globalErrorCount: observation.execution.globalErrorCount,
    suiteFilesSha256: observation.settings?.suiteFilesSha256,
    rosterSha256: observation.discovery.rosterSha256,
    workers: observation.settings?.workers,
    processDurationMs: observation.execution.durationMs,
    zeroDiscovery: selected.size === 0, projects, skipEvidence, unselected, unresolved,
    observations,
  };
}

export function compareFrontendInventories(reference, candidate) {
  const before = new Map(reference.observations.map(test => [test.key, test]));
  const after = new Map(candidate.observations.map(test => [test.key, test]));
  const missing = [...before.keys()].filter(key => !after.has(key));
  const added = [...after.keys()].filter(key => !before.has(key));
  const changedAttempts = [...before].filter(([key, test]) =>
    after.has(key) && JSON.stringify(test) !== JSON.stringify(after.get(key))).map(([key]) => key);
  const skipDigestIndex = report => new Map(
    report.skipEvidence.map(({ testIdSha256, projectName, repeatEachIndex, declared, runtime }) => [
      JSON.stringify([projectName, testIdSha256, repeatEachIndex]),
      JSON.stringify([[...declared].sort(), [...runtime].sort()]),
    ]),
  );
  const beforeSkips = skipDigestIndex(reference);
  const afterSkips = skipDigestIndex(candidate);
  const changedSkipReasons = [...new Set([...beforeSkips.keys(), ...afterSkips.keys()])]
    .filter(key => beforeSkips.get(key) !== afterSkips.get(key));
  const runSummary = report => ({
    runId: report.runId, runAttempt: report.runAttempt, sourceSha: report.sourceSha,
    processExitCode: report.processExitCode, globalErrorCount: report.globalErrorCount,
    zeroDiscovery: report.zeroDiscovery, unselected: report.unselected, unresolved: report.unresolved,
    workers: report.workers, processDurationMs: report.processDurationMs,
  });
  return {
    sameSource: Boolean(reference.sourceSha) && reference.sourceSha === candidate.sourceSha,
    sameSuiteFiles: Boolean(reference.suiteFilesSha256) && reference.suiteFilesSha256 === candidate.suiteFilesSha256,
    sameDiscovery: Boolean(reference.rosterSha256) && reference.rosterSha256 === candidate.rosterSha256,
    processDurationDeltaMs: [reference.processDurationMs, candidate.processDurationMs]
      .every(value => Number.isFinite(value) && value >= 0)
      ? candidate.processDurationMs - reference.processDurationMs : null,
    reference: runSummary(reference), candidate: runSummary(candidate),
    missing, added, changedAttempts, changedSkipReasons,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const paths = process.argv.slice(2);
  if (paths.length < 1 || paths.length > 2) {
    throw new Error('Expected one observation path or reference and candidate paths');
  }
  const [reference, candidate] = paths.map(path => reportFrontendInventory(JSON.parse(readFileSync(path, 'utf8'))));
  console.log(JSON.stringify(candidate ? compareFrontendInventories(reference, candidate) : reference, null, 2));
}
