import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const elapsedTargetsSeconds = { push: 1800, nightly: 21600, weekly: null };

function timestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value)) {
    throw new Error('Expected a UTC timestamp.');
  }
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new Error('Invalid UTC timestamp.');
  return parsed;
}

function reportRunnerUsage(jobs, start, end, runEnds) {
  if (!Array.isArray(jobs) || jobs.length === 0) {
    throw new Error('Expected a nonempty, complete runner job capture.');
  }
  const identities = new Set();
  const executionIntervals = [];
  let runnerMilliseconds = 0;
  let retryMilliseconds = 0;
  let provisioningMilliseconds = 0;
  let firstJobCreated = end;
  for (const job of jobs) {
    if (!Number.isSafeInteger(job.id) || job.id <= 0 || identities.has(job.id) ||
        !runEnds.has(job.runId) || !Number.isSafeInteger(job.attempt) || job.attempt < 1) {
      throw new Error('Expected unique runner jobs attributed to a cohort run and attempt.');
    }
    identities.add(job.id);
    const created = timestamp(job.createdAt);
    const started = timestamp(job.startedAt);
    const completed = timestamp(job.completedAt);
    if (created < start || started < created || completed < started || completed > runEnds.get(job.runId)) {
      throw new Error('Runner job timing falls outside its cohort or is out of order.');
    }
    const execution = completed - started;
    firstJobCreated = Math.min(firstJobCreated, created);
    executionIntervals.push({ started, completed });
    runnerMilliseconds += execution;
    provisioningMilliseconds += started - created;
    if (job.attempt > 1) retryMilliseconds += execution;
  }
  executionIntervals.sort((left, right) => left.started - right.started);
  let activeMilliseconds = 0;
  let activeUntil = start;
  for (const { started, completed } of executionIntervals) {
    activeMilliseconds += Math.max(0, completed - Math.max(started, activeUntil));
    activeUntil = Math.max(activeUntil, completed);
  }
  return {
    count: identities.size,
    runnerSeconds: runnerMilliseconds / 1000,
    laterAttemptRunnerSeconds: retryMilliseconds / 1000,
    jobCreationToStartSeconds: provisioningMilliseconds / 1000,
    triggerToFirstRunnerJobCreationSeconds: (firstJobCreated - start) / 1000,
    lastRunnerJobCompletionToResultSeconds: (end - activeUntil) / 1000,
    wallClockWithRunnerExecutionSeconds: activeMilliseconds / 1000,
    wallClockWithoutRunnerExecutionSeconds: (end - start - activeMilliseconds) / 1000,
  };
}

// Inputs describe one admitted trigger cohort. Callers reconcile applicable runs
// before setting complete, including separating later ready-for-review events.
export function reportVerificationTiming({ tier, triggeredAt, complete, runs, jobs }) {
  if (!Object.hasOwn(elapsedTargetsSeconds, tier)) throw new Error('Unknown verification tier.');
  if (typeof complete !== 'boolean' || !Array.isArray(runs)) throw new Error('Invalid cohort.');
  const start = timestamp(triggeredAt);
  const targetSeconds = elapsedTargetsSeconds[tier];
  const runEnds = new Map();
  const completions = runs.map(run => {
    if (!Number.isSafeInteger(run.id) || run.id <= 0 || runEnds.has(run.id)) {
      throw new Error('Expected unique native run IDs.');
    }
    if (run.completedAt === null) {
      runEnds.set(run.id, null);
      return null;
    }
    const end = timestamp(run.completedAt);
    if (end < start) throw new Error('A run completed before its trigger.');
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
  if (jobs !== undefined) report.runnerUsage = reportRunnerUsage(jobs, start, end, runEnds);
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cohort = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  console.log(JSON.stringify(reportVerificationTiming(cohort), null, 2));
}
