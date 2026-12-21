import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import { identityKey, readEvidenceJson, validateObservation } from '../../tests/ui/frontend-execution-evidence.mjs';

function executionResults(observation) {
  return new Map(observation.execution.tests.map(test => [identityKey(test), {
    outcome: test.outcome,
    finalExpectedStatus: test.finalExpectedStatus,
    attempts: test.attempts.map(({ retry, status, expectedStatus, skipReasonSha256s }) =>
      ({ retry, status, expectedStatus, skipReasonSha256s })),
  }]));
}

function summary(observation) {
  const { sourceSha, runId, runAttempt, jobKey, environment, settings, discovery, execution } = observation;
  const outcomes = { expected: 0, unexpected: 0, flaky: 0, skipped: 0 };
  let retries = 0;
  for (const result of execution.tests) {
    outcomes[result.outcome]++;
    retries += result.attempts.length - 1;
  }
  return { sourceSha, runId, runAttempt, jobKey, environment, workers: settings.workers,
    rosterSha256: discovery.rosterSha256, selected: discovery.tests.length, outcomes, retries,
    status: execution.status, processExitCode: execution.processExitCode,
    globalErrorCount: execution.globalErrorCount, durationMs: execution.durationMs };
}

export function compareFrontendObservations(before, after) {
  const baseline = validateObservation(before, undefined, before?.settings?.workers);
  const candidate = validateObservation(after, undefined, after?.settings?.workers);
  const { workers: baselineWorkers, ...baselineSettings } = baseline.settings;
  const { workers: candidateWorkers, ...candidateSettings } = candidate.settings;
  const baselineResults = executionResults(baseline);
  const candidateResults = executionResults(candidate);
  const missing = [...baselineResults.keys()].filter(id => !candidateResults.has(id));
  const added = [...candidateResults.keys()].filter(id => !baselineResults.has(id));
  const changed = [...baselineResults.keys()].filter(id =>
    candidateResults.has(id) && !isDeepStrictEqual(baselineResults.get(id), candidateResults.get(id)));
  return {
    baseline: summary(baseline), candidate: summary(candidate),
    sameSuiteSettingsExceptWorkers: isDeepStrictEqual(baselineSettings, candidateSettings),
    sameDiscovery: baseline.discovery.rosterSha256 === candidate.discovery.rosterSha256,
    workerChange: { before: baselineWorkers, after: candidateWorkers },
    missing, added, changed,
    executionDurationDeltaMs: candidate.execution.durationMs - baseline.execution.durationMs,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [before, after] = process.argv.slice(2);
    if (process.argv.length !== 4) throw new Error('Expected two observation files.');
    const report = compareFrontendObservations(readEvidenceJson(before), readEvidenceJson(after));
    console.log(JSON.stringify(report, null, 2));
  } catch {
    console.error('Supply two valid frontend observation.json files to compare.');
    process.exitCode = 1;
  }
}
