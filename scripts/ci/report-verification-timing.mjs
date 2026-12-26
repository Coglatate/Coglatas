import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const elapsedTargetsSeconds = { push: 1800, nightly: 21600, weekly: null, manual: null,
  'merge-queue': null, main: null, release: null };

function timestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/.test(value)) {
    throw new Error('Expected a UTC timestamp.');
  }
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 19) !== value.slice(0, 19)) {
    throw new Error('Invalid UTC timestamp.');
  }
  return parsed;
}

function observedRunnerCriticalChain(jobs) {
  const byId = new Map(jobs.map(job => [job.id, job]));
  const complete = new Map();
  const visiting = new Set();
  function trace(job) {
    if (visiting.has(job.id)) throw new Error('Job dependencies contain a cycle.');
    if (complete.has(job.id)) return complete.get(job.id);
    if (!Array.isArray(job.dependencyJobIds) || new Set(job.dependencyJobIds).size !== job.dependencyJobIds.length) {
      throw new Error('Expected unique dependency job IDs for every runner job.');
    }
    visiting.add(job.id);
    const prerequisites = job.dependencyJobIds.map(id => {
      const dependency = byId.get(id);
      if (!dependency || dependency.runId !== job.runId || dependency.attempt !== job.attempt ||
          dependency.completed > job.started) {
        throw new Error('Expected each dependency to have finished in the same workflow attempt.');
      }
      return dependency;
    }).sort((left, right) => right.completed - left.completed || left.id - right.id);
    for (const dependency of prerequisites) trace(dependency);
    const last = prerequisites[0];
    const previous = last && complete.get(last.id);
    const chain = {
      jobIds: [...(previous?.jobIds ?? []), job.id],
      started: previous?.started ?? job.started,
      execution: (previous?.execution ?? 0) + job.completed - job.started,
    };
    visiting.delete(job.id);
    complete.set(job.id, chain);
    return chain;
  }

  for (const job of jobs) trace(job);
  const terminal = jobs.reduce((latest, job) =>
    job.completed > latest.completed || (job.completed === latest.completed && job.id < latest.id) ? job : latest);
  const { jobIds, started, execution } = complete.get(terminal.id);
  const elapsed = terminal.completed - started;
  return {
    runId: terminal.runId,
    attempt: terminal.attempt,
    jobIds,
    elapsedSeconds: elapsed / 1000,
    executionSeconds: execution / 1000,
    betweenJobsSeconds: (elapsed - execution) / 1000,
  };
}

function observedRunnerPeak(intervals) {
  const changes = new Map();
  for (const { started, completed } of intervals) {
    changes.set(started, (changes.get(started) ?? 0) + 1);
    changes.set(completed, (changes.get(completed) ?? 0) - 1);
  }
  let active = 0;
  let peak = 0;
  for (const [, change] of [...changes].sort(([left], [right]) => left - right)) {
    active += change;
    peak = Math.max(peak, active);
  }
  return peak;
}

function reportArtifacts(artifacts, runEnds) {
  if (!Array.isArray(artifacts)) throw new Error('Expected a complete array of retained native artifacts.');
  const identities = new Set();
  let bytes = 0;
  for (const { id, runId, sizeBytes } of artifacts) {
    if (!Number.isSafeInteger(id) || id < 1 || identities.has(id) || !runEnds.has(runId) ||
        !Number.isSafeInteger(sizeBytes) || sizeBytes < 0 || !Number.isSafeInteger(bytes + sizeBytes)) {
      throw new Error('Expected unique artifacts with known sizes attributed to cohort runs.');
    }
    identities.add(id);
    bytes += sizeBytes;
  }
  return { count: identities.size, bytes };
}

function reportRunnerUsage(jobs, start, end, runEnds, runStarts) {
  if (!Array.isArray(jobs) || jobs.length === 0) {
    throw new Error('Expected a nonempty, complete runner job capture.');
  }
  const identities = new Set();
  const executionIntervals = [];
  let runnerMilliseconds = 0;
  let retryMilliseconds = 0;
  let provisioningMilliseconds = 0;
  let firstJobCreated = end;
  const firstJobByRun = new Map();
  const captureTimedSteps = jobs.some(job => job.timedSteps !== undefined);
  const timedStepUsage = {
    'artifact-transfer': { count: 0, runnerMilliseconds: 0 },
    'dependency-setup': { count: 0, runnerMilliseconds: 0 },
  };
  const cacheOutcomes = new Map();
  for (const job of jobs) {
    if (!Number.isSafeInteger(job.id) || job.id <= 0 || identities.has(job.id) ||
        !runEnds.has(job.runId) || !Number.isSafeInteger(job.attempt) || job.attempt < 1) {
      throw new Error('Expected unique runner jobs attributed to a cohort run and attempt.');
    }
    identities.add(job.id);
    const created = timestamp(job.createdAt);
    const started = timestamp(job.startedAt);
    const completed = timestamp(job.completedAt);
    if (created < (runStarts.get(job.runId) ?? start) || started < created ||
        completed < started || completed > runEnds.get(job.runId)) {
      throw new Error('Runner job timing falls outside its cohort or is out of order.');
    }
    const execution = completed - started;
    firstJobCreated = Math.min(firstJobCreated, created);
    firstJobByRun.set(job.runId, Math.min(firstJobByRun.get(job.runId) ?? end, created));
    executionIntervals.push({ id: job.id, runId: job.runId, attempt: job.attempt,
      dependencyJobIds: job.dependencyJobIds, started, completed });
    runnerMilliseconds += execution;
    provisioningMilliseconds += started - created;
    if (job.attempt > 1) retryMilliseconds += execution;
    if (captureTimedSteps) {
      if (!Array.isArray(job.timedSteps)) throw new Error('Expected a timed step capture for every runner job.');
      const numbers = new Set();
      for (const step of job.timedSteps) {
        if (!Number.isSafeInteger(step.number) || step.number <= 0 || numbers.has(step.number) ||
            !Object.hasOwn(timedStepUsage, step.kind)) {
          throw new Error('Expected unique native step numbers and supported timing categories.');
        }
        numbers.add(step.number);
        const stepStart = timestamp(step.startedAt);
        const stepEnd = timestamp(step.completedAt);
        if (stepStart < started || stepEnd < stepStart || stepEnd > completed) {
          throw new Error('Timed step falls outside its job or is out of order.');
        }
        timedStepUsage[step.kind].count += 1;
        timedStepUsage[step.kind].runnerMilliseconds += stepEnd - stepStart;
        if (step.cacheOutcome !== undefined) {
          if (step.kind !== 'dependency-setup' ||
              !['exact-hit', 'fallback-hit', 'miss', 'disabled', 'unknown'].includes(step.cacheOutcome)) {
            throw new Error('Expected a supported cache outcome on a dependency setup step.');
          }
          const result = cacheOutcomes.get(step.cacheOutcome) ?? { count: 0, runnerSeconds: 0 };
          result.count++;
          result.runnerSeconds += (stepEnd - stepStart) / 1000;
          cacheOutcomes.set(step.cacheOutcome, result);
        }
      }
    }
  }
  executionIntervals.sort((left, right) => left.started - right.started);
  let activeMilliseconds = 0;
  let activeUntil = start;
  for (const { started, completed } of executionIntervals) {
    activeMilliseconds += Math.max(0, completed - Math.max(started, activeUntil));
    activeUntil = Math.max(activeUntil, completed);
  }
  const usage = {
    count: identities.size,
    runnerSeconds: runnerMilliseconds / 1000,
    laterAttemptRunnerSeconds: retryMilliseconds / 1000,
    jobCreationToStartSeconds: provisioningMilliseconds / 1000,
    triggerToFirstRunnerJobCreationSeconds: (firstJobCreated - start) / 1000,
    lastRunnerJobCompletionToResultSeconds: (end - activeUntil) / 1000,
    wallClockWithRunnerExecutionSeconds: activeMilliseconds / 1000,
    wallClockWithoutRunnerExecutionSeconds: (end - start - activeMilliseconds) / 1000,
    peakConcurrentRunnerJobs: observedRunnerPeak(executionIntervals),
  };
  if (jobs.some(job => job.dependencyJobIds !== undefined)) {
    usage.observedRunnerCriticalChain = observedRunnerCriticalChain(executionIntervals);
  }
  if (runStarts.size > 0) {
    const waits = [...firstJobByRun].map(([runId, created]) => ({
      runId,
      workflowCreationToFirstJobCreationSeconds: (created - runStarts.get(runId)) / 1000,
    }));
    const duration = wait => wait.workflowCreationToFirstJobCreationSeconds;
    waits.sort((left, right) => duration(right) - duration(left) || left.runId - right.runId);
    usage.workflowAdmission = {
      workflowsWithoutCapturedJobs: runStarts.size - waits.length,
      seconds: summarizeValues(waits.map(duration)),
      longest: waits[0],
    };
  }
  if (captureTimedSteps) {
    usage.timedSteps = Object.fromEntries(Object.entries(timedStepUsage).map(([kind, { count, runnerMilliseconds }]) =>
      [kind, { count, runnerSeconds: runnerMilliseconds / 1000 }]));
  }
  if (cacheOutcomes.size > 0) usage.cacheSetup = Object.fromEntries(cacheOutcomes.entries());
  if (jobs.some(job => job.conclusion !== undefined)) {
    const executedConclusions = new Set(['success', 'failure', 'timed_out', 'cancelled']);
    if (jobs.some(job => !executedConclusions.has(job.conclusion))) {
      throw new Error('Expected a terminal execution conclusion for every captured runner job.');
    }
    const firstAttempt = jobs.filter(job => job.attempt === 1);
    const failures = firstAttempt.filter(job => job.conclusion === 'failure' || job.conclusion === 'timed_out');
    const failed = failures.length;
    const cancelled = firstAttempt.filter(job => job.conclusion === 'cancelled').length;
    const completed = firstAttempt.length - cancelled;
    usage.firstAttempt = { completed, failed, cancelled, failureRate: completed === 0 ? null : failed / completed };
    usage.firstAttemptFailureFeedbackSeconds = failed === 0 ? null :
      (failures.reduce((earliest, job) => Math.min(earliest, timestamp(job.completedAt)), end) - start) / 1000;
  }
  return usage;
}

// Inputs describe one admitted trigger cohort. Callers reconcile applicable runs
// before setting complete, including separating later ready-for-review events.
export function reportVerificationTiming({ tier, triggeredAt, complete, runs, jobs, artifacts, nextTriggerAt }) {
  if (!Object.hasOwn(elapsedTargetsSeconds, tier)) throw new Error('Unknown verification tier.');
  if (typeof complete !== 'boolean' || !Array.isArray(runs)) throw new Error('Invalid cohort.');
  const start = timestamp(triggeredAt);
  const nextTrigger = nextTriggerAt === undefined ? null : timestamp(nextTriggerAt);
  if (nextTrigger !== null && nextTrigger <= start) {
    throw new Error('The next trigger must follow the measured trigger.');
  }
  const targetSeconds = elapsedTargetsSeconds[tier];
  const runEnds = new Map();
  const runStarts = new Map();
  const captureRunStarts = nextTrigger !== null || runs.some(run => run.createdAt !== undefined);
  const completions = runs.map(run => {
    if (!Number.isSafeInteger(run.id) || run.id <= 0 || runEnds.has(run.id)) {
      throw new Error('Expected unique native run IDs.');
    }
    if (captureRunStarts) {
      const created = timestamp(run.createdAt);
      if (created < start) throw new Error('A workflow was created before its trigger.');
      if (nextTrigger !== null && created >= nextTrigger) {
        throw new Error('A workflow was created at or after the next trigger. Reconcile cohort membership.');
      }
      runStarts.set(run.id, created);
    }
    if (run.completedAt === null) {
      runEnds.set(run.id, null);
      return null;
    }
    const end = timestamp(run.completedAt);
    if (end < (runStarts.get(run.id) ?? start)) throw new Error('A run completed before its trigger or creation.');
    runEnds.set(run.id, end);
    return end;
  });
  if (!complete || completions.length === 0 || completions.includes(null)) {
    return { tier, targetSeconds, elapsedSeconds: null, timing: 'inconclusive' };
  }
  const end = completions.reduce((last, completed) => Math.max(last, completed), start);
  const elapsedSeconds = (end - start) / 1000;
  const timing = targetSeconds === null ? 'observed' : elapsedSeconds <= targetSeconds ? 'within-target' : 'over-target';
  const report = { tier, targetSeconds, elapsedSeconds, timing };
  if (runs.some(run => run.firstAttemptConclusion !== undefined)) {
    const conclusions = runs.map(run => run.firstAttemptConclusion);
    const allowed = new Set(['success', 'failure', 'timed_out', 'cancelled', 'skipped']);
    if (conclusions.some(conclusion => !allowed.has(conclusion))) {
      throw new Error('Expected a terminal first-attempt conclusion for every captured workflow.');
    }
    const failed = conclusions.some(conclusion => conclusion === 'failure' || conclusion === 'timed_out');
    report.firstWorkflowAttempt = failed ? 'failure'
      : conclusions.includes('cancelled') ? 'cancelled'
        : conclusions.includes('success') ? 'success' : 'skipped';
  }
  if (jobs !== undefined) report.runnerUsage = reportRunnerUsage(jobs, start, end, runEnds, runStarts);
  if (artifacts !== undefined) report.retainedArtifacts = reportArtifacts(artifacts, runEnds);
  return report;
}

function summarizeValues(values) {
  values.sort((left, right) => left - right);
  const percentile = fraction => values[Math.ceil(values.length * fraction) - 1] ?? null;
  return { count: values.length, p50: percentile(0.5), p95: percentile(0.95) };
}

export function summarizeVerificationTiming(cohorts) {
  if (!Array.isArray(cohorts) || cohorts.length === 0) throw new Error('Expected at least one timing cohort.');
  const tier = cohorts[0].tier;
  const runIds = new Set();
  const reports = cohorts.map(cohort => {
    const report = reportVerificationTiming(cohort);
    if (report.tier !== tier) throw new Error('Summarize each execution tier independently.');
    for (const { id } of cohort.runs) {
      if (runIds.has(id)) throw new Error('A native run cannot contribute to multiple timing cohorts.');
      runIds.add(id);
    }
    return report;
  });
  const measured = reports.filter(report => report.elapsedSeconds !== null);
  const usage = measured.flatMap(report => report.runnerUsage ? [report.runnerUsage] : []);
  const firstAttempts = usage.flatMap(item => item.firstAttempt ? [item.firstAttempt] : []);
  const timed = usage.filter(item => item.timedSteps);
  const completed = firstAttempts.reduce((total, item) => total + item.completed, 0);
  const failed = firstAttempts.reduce((total, item) => total + item.failed, 0);
  const summary = {
    tier,
    cohortCount: cohorts.length,
    inconclusiveCount: reports.length - measured.length,
    overTargetCount: measured.filter(report => report.timing === 'over-target').length,
    elapsedSeconds: summarizeValues(measured.map(report => report.elapsedSeconds)),
    runnerSeconds: summarizeValues(usage.map(item => item.runnerSeconds)),
    laterAttemptRunnerSeconds: summarizeValues(usage.map(item => item.laterAttemptRunnerSeconds)),
    jobCreationToStartSeconds: summarizeValues(usage.map(item => item.jobCreationToStartSeconds)),
    peakConcurrentRunnerJobs: summarizeValues(usage.map(item => item.peakConcurrentRunnerJobs)),
    firstAttemptFailureFeedbackSeconds: summarizeValues(usage.flatMap(item =>
      typeof item.firstAttemptFailureFeedbackSeconds === 'number' ? [item.firstAttemptFailureFeedbackSeconds] : [])),
    retainedArtifactBytes: summarizeValues(measured.flatMap(item => item.retainedArtifacts ? [item.retainedArtifacts.bytes] : [])),
    firstAttempt: {
      cohortCount: firstAttempts.length,
      completed,
      failed,
      cancelled: firstAttempts.reduce((total, item) => total + item.cancelled, 0),
      failureRate: completed === 0 ? null : failed / completed,
    },
  };
  const cacheSetup = new Map();
  for (const item of usage) {
    for (const [outcome, measurement] of Object.entries(item.cacheSetup ?? {})) {
      const total = cacheSetup.get(outcome) ?? { count: 0, runnerSeconds: 0 };
      total.count += measurement.count;
      total.runnerSeconds += measurement.runnerSeconds;
      cacheSetup.set(outcome, total);
    }
  }
  if (cacheSetup.size > 0) summary.cacheSetup = Object.fromEntries(cacheSetup);
  if (timed.length > 0) {
    summary.timedStepRunnerSeconds = Object.fromEntries(
      ['artifact-transfer', 'dependency-setup'].map(kind => [
        kind, summarizeValues(timed.map(item => item.timedSteps[kind].runnerSeconds)),
      ]));
  }
  const chains = usage.flatMap(item => item.observedRunnerCriticalChain ? [item.observedRunnerCriticalChain] : []);
  if (chains.length > 0) {
    summary.observedRunnerCriticalChainSeconds = {
      elapsed: summarizeValues(chains.map(chain => chain.elapsedSeconds)),
      execution: summarizeValues(chains.map(chain => chain.executionSeconds)),
      betweenJobs: summarizeValues(chains.map(chain => chain.betweenJobsSeconds)),
    };
  }
  const outcomes = measured.flatMap(report => report.firstWorkflowAttempt ? [report.firstWorkflowAttempt] : []);
  if (outcomes.length > 0) {
    const counts = { success: 0, failure: 0, cancelled: 0, skipped: 0 };
    for (const outcome of outcomes) counts[outcome]++;
    const qualified = counts.success + counts.failure;
    summary.firstWorkflowAttempt = {
      cohortCount: outcomes.length, ...counts, failureRate: qualified ? counts.failure / qualified : null,
    };
  }
  return summary;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cohort = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  const report = Array.isArray(cohort) ? summarizeVerificationTiming(cohort) : reportVerificationTiming(cohort);
  console.log(JSON.stringify(report, null, 2));
}
