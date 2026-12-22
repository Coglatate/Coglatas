import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { reportVerificationTiming } from './report-verification-timing.mjs';

const terminalJob = new Set(['success', 'failure', 'timed_out', 'cancelled']);

function listFromPages(pages, key) {
  if (!Array.isArray(pages) || !pages.length || pages.some(page => !Array.isArray(page[key]))) {
    throw new Error(`Incomplete native ${key} response.`);
  }
  const rows = pages.flatMap(page => page[key]);
  if (pages.some(page => page.total_count !== rows.length)) {
    throw new Error(`Incomplete or changing native ${key} inventory.`);
  }
  return rows;
}

export function collectVerificationTiming({ repository, tier, sha, triggeredAt, runIds, stepClasses, nextTriggerAt }, read) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository) || !/^[0-9a-f]{40}$/.test(sha) ||
      !Array.isArray(runIds) || !runIds.length || new Set(runIds).size !== runIds.length ||
      runIds.some(id => !Number.isSafeInteger(id) || id <= 0)) {
    throw new Error('Expected repository, exact SHA and unique native run IDs.');
  }
  if (stepClasses !== undefined && (!stepClasses || Array.isArray(stepClasses) || typeof stepClasses !== 'object' ||
      Object.entries(stepClasses).some(([name, kind]) => !name.trim() ||
        !['artifact-transfer', 'dependency-setup'].includes(kind)))) {
    throw new Error('Expected exact step names mapped to supported timing categories.');
  }
  const runs = [], jobs = [], artifacts = [];
  const snapshots = new Map();
  for (const id of runIds) {
    const path = `repos/${repository}/actions/runs/${id}`;
    const run = read(path);
    const attemptCount = run.run_attempt;
    if (run.id !== id || run.head_sha !== sha || run.status !== 'completed' ||
        !Number.isSafeInteger(attemptCount) || attemptCount < 1) {
      throw new Error(`Run ${id} is unfinished or does not match the exact candidate.`);
    }
    if (tier === 'merge-queue' && run.event !== 'merge_group') {
      throw new Error(`Run ${id} was not triggered by a merge group.`);
    }
    if (tier === 'push' && ['schedule', 'workflow_dispatch', 'merge_group'].includes(run.event)) {
      throw new Error(`Run ${id} with event ${run.event} cannot contribute to Push timing.`);
    }
    if (['nightly', 'weekly'].includes(tier) && run.event !== 'schedule') {
      throw new Error(`Run ${id} requires a native schedule event for ${tier} timing.`);
    }
    snapshots.set(path, run);
    const first = attemptCount === 1 ? run : read(`${path}/attempts/1`);
    if (first.id !== id || first.head_sha !== sha || first.status !== 'completed' || first.run_attempt !== 1) {
      throw new Error(`Run ${id} lacks its original attempt.`);
    }
    runs.push({ id, event: run.event, workflowPath: run.path, attemptCount,
      createdAt: run.created_at, completedAt: run.updated_at, firstAttemptConclusion: first.conclusion });
    for (let attempt = 1; attempt <= attemptCount; attempt++) {
      const rows = listFromPages(read(`${path}/attempts/${attempt}/jobs?per_page=100`, true), 'jobs');
      for (const row of rows) {
        if (row.run_id !== id || row.run_attempt !== attempt || row.status !== 'completed') {
          throw new Error(`Job ${row.id} does not match the requested completed attempt.`);
        }
        if (!row.runner_id) continue;
        if (!terminalJob.has(row.conclusion)) throw new Error(`Unsupported conclusion on runner job ${row.id}.`);
        const job = { id: row.id, runId: id, attempt, conclusion: row.conclusion,
          createdAt: row.created_at, startedAt: row.started_at, completedAt: row.completed_at };
        if (stepClasses !== undefined) {
          if (!Array.isArray(row.steps)) throw new Error(`Missing native steps for runner job ${row.id}.`);
          job.timedSteps = row.steps.filter(step => Object.hasOwn(stepClasses, step.name) &&
            terminalJob.has(step.conclusion)).map(step => ({
            number: step.number, kind: stepClasses[step.name],
            startedAt: step.started_at, completedAt: step.completed_at,
          }));
        }
        jobs.push(job);
      }
    }
    const receipts = listFromPages(read(`${path}/artifacts?per_page=100`, true), 'artifacts');
    artifacts.push(...receipts.filter(row => row.expired === false)
      .map(row => ({ id: row.id, runId: id, sizeBytes: row.size_in_bytes })));
  }
  for (const [path, run] of snapshots) {
    const check = read(path);
    if (check.id !== run.id || check.status !== 'completed' || check.run_attempt !== run.run_attempt ||
        check.updated_at !== run.updated_at || check.head_sha !== sha || check.conclusion !== run.conclusion) {
      throw new Error(`Run ${run.id} changed during capture.`);
    }
    if (check.created_at !== run.created_at) {
      throw new Error(`Run ${run.id} creation timestamp changed during capture.`);
    }
  }
  const capture = { repository, sourceSha: sha, tier, triggeredAt, complete: true, runs, artifacts };
  if (nextTriggerAt !== undefined) capture.nextTriggerAt = nextTriggerAt;
  if (jobs.length) capture.jobs = jobs;
  reportVerificationTiming(capture);
  return capture;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { positionals, values } = parseArgs({ options: {
      'step-classes': { type: 'string' },
      'next-trigger-at': { type: 'string' },
    }, allowPositionals: true });
    const [repository, tier, sha, triggeredAt, ...ids] = positionals;
    const stepClasses = values['step-classes'] === undefined
      ? undefined : JSON.parse(readFileSync(values['step-classes'], 'utf8'));
    const capture = collectVerificationTiming({ repository, tier, sha, triggeredAt, runIds: ids.map(Number), stepClasses,
      nextTriggerAt: values['next-trigger-at'] },
      (path, paginated) => JSON.parse(execFileSync('gh', [
        'api', ...(paginated ? ['--paginate', '--slurp'] : []), path,
      ], { encoding: 'utf8', timeout: 30_000, maxBuffer: 16 * 1024 * 1024 })));
    console.log(JSON.stringify(capture, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
