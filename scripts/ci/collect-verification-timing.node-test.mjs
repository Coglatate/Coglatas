import assert from 'node:assert/strict';
import test from 'node:test';
import { collectVerificationTiming } from './collect-verification-timing.mjs';
import { reportVerificationTiming } from './report-verification-timing.mjs';

const sha = 'a'.repeat(40);
const start = '2026-12-21T10:00:00Z';
const end = '2026-12-21T10:02:00Z';
const inputs = { repository: 'owner/repo', tier: 'push', sha, triggeredAt: start, runIds: [7] };
const path = 'repos/owner/repo/actions/runs/7';
const run = { id: 7, head_sha: sha, status: 'completed', run_attempt: 2,
  created_at: start, updated_at: end, conclusion: 'success', event: 'pull_request', path: '.github/workflows/ci.yml' };
const row = { id: 13, run_id: 7, run_attempt: 1, head_sha: sha, runner_id: 14, status: 'completed',
  conclusion: 'failure', created_at: start, started_at: start, completed_at: end };
const artifactRun = { id: 7, head_sha: sha };
const firstPath = `${path}/attempts/1/jobs?per_page=100`;

function nativeResponses() {
  return new Map([
    [path, run],
    [`${path}/attempts/1`, { ...run, run_attempt: 1, conclusion: 'failure' }],
    [firstPath, [{ total_count: 2, jobs: [row] }, {
      total_count: 2, jobs: [{ ...row, id: 15, runner_id: null, conclusion: 'skipped' }],
    }]],
    [`${path}/attempts/2/jobs?per_page=100`, [{
      total_count: 1, jobs: [{ ...row, id: 16, run_attempt: 2, conclusion: 'success' }],
    }]],
    [`${path}/artifacts?per_page=100`, [{
      total_count: 2, artifacts: [{ id: 17, size_in_bytes: 40, expired: false, workflow_run: artifactRun },
        { id: 18, size_in_bytes: 80, expired: true, workflow_run: artifactRun }],
    }]],
  ]);
}

test('collects all attempts and pages without counting skipped jobs or expired artifacts', () => {
  const responses = nativeResponses();
  const capture = collectVerificationTiming(inputs, key => responses.get(key));
  const report = reportVerificationTiming(capture);
  assert.equal(report.firstWorkflowAttempt, 'failure');
  assert.equal(capture.repository, inputs.repository);
  assert.equal(capture.sourceSha, sha);
  assert.equal(capture.runs[0].attemptCount, 2);
  assert.equal(capture.runs[0].event, 'pull_request');
  assert.equal(capture.runs[0].workflowPath, '.github/workflows/ci.yml');
  assert.equal(report.runnerUsage.laterAttemptRunnerSeconds, 120);
  assert.deepEqual(capture.jobs.map(job => job.id), [13, 16]);
  assert.deepEqual(report.retainedArtifacts, { count: 1, bytes: 40 });
});

test('rejects a duplicate skipped job across otherwise count-matching pages', () => {
  const skipped = { ...row, id: 15, runner_id: null, conclusion: 'skipped' };
  const responses = nativeResponses().set(firstPath, [
    { total_count: 3, jobs: [row, skipped] },
    { total_count: 3, jobs: [skipped] },
  ]);
  assert.throws(() => collectVerificationTiming(inputs, key => responses.get(key)), /duplicate native jobs/);
});

test('rejects a duplicate expired artifact across otherwise count-matching pages', () => {
  const expired = { id: 18, size_in_bytes: 80, expired: true, workflow_run: artifactRun };
  const responses = nativeResponses().set(`${path}/artifacts?per_page=100`, [
    { total_count: 3, artifacts: [{ ...expired, id: 17, expired: false }, expired] },
    { total_count: 3, artifacts: [expired] },
  ]);
  assert.throws(() => collectVerificationTiming(inputs, key => responses.get(key)), /duplicate native artifacts/);
});

test('requires a native ID even for a job without a runner or an expired artifact', () => {
  const responses = nativeResponses().set(firstPath, [
    { total_count: 1, jobs: [{ ...row, id: undefined, runner_id: null, conclusion: 'skipped' }] },
  ]);
  assert.throws(() => collectVerificationTiming(inputs, key => responses.get(key)), /Invalid native jobs ID/);

  const invalidArtifact = nativeResponses().set(`${path}/artifacts?per_page=100`, [
    { total_count: 1, artifacts: [{ id: 0, expired: true, workflow_run: artifactRun }] },
  ]);
  assert.throws(() => collectVerificationTiming(inputs, key => invalidArtifact.get(key)), /Invalid native artifacts ID/);
});

test('a merge queue capture requires a native merge_group event', () => {
  const responses = nativeResponses();
  const request = { ...inputs, tier: 'merge-queue' };
  assert.throws(() => collectVerificationTiming(request, key => responses.get(key)), /not triggered by a merge group/);
  responses.set(path, { ...run, event: 'merge_group' });
  const capture = collectVerificationTiming(request, key => responses.get(key));
  assert.equal(capture.runs[0].event, 'merge_group');
  assert.equal(reportVerificationTiming(capture).targetSeconds, null);
});

test('admits only native push and pull request events to a Push cohort', () => {
  for (const event of ['schedule', 'workflow_dispatch', 'merge_group', 'workflow_run', undefined]) {
    const responses = nativeResponses().set(path, { ...run, event });
    assert.throws(() => collectVerificationTiming(inputs, key => responses.get(key)),
      /cannot contribute to Push timing/);
  }
});

test('includes native push alongside pull request validation', () => {
  const responses = nativeResponses().set(path, { ...run, event: 'push' });
  const capture = collectVerificationTiming(inputs, key => responses.get(key));
  assert.equal(capture.runs[0].event, 'push');
  assert.equal(reportVerificationTiming(capture).targetSeconds, 1800);
});

test('Nightly and Weekly captures require a scheduled event', () => {
  for (const tier of ['nightly', 'weekly']) {
    const request = { ...inputs, tier };
    const responses = nativeResponses().set(path, { ...run, event: 'workflow_dispatch' });
    assert.throws(() => collectVerificationTiming(request, key => responses.get(key)),
      /requires a native schedule event/);
    responses.set(path, { ...run, event: 'schedule' });
    const capture = collectVerificationTiming(request, key => responses.get(key));
    assert.equal(capture.runs[0].event, 'schedule');
    assert.equal(reportVerificationTiming(capture).targetSeconds, tier === 'nightly' ? 21600 : null);
  }
});

test('rejects wrong SHA, incomplete pages, wrong attempts and changes during capture', () => {
  const read = responses => key => responses.get(key);
  for (const [key, value, message] of [
    [path, { ...run, head_sha: 'b'.repeat(40) }, /exact candidate/],
    [path, { ...run, status: 'in_progress' }, /unfinished/],
    [firstPath, [{ total_count: 2, jobs: [row] }], /inventory/],
    [firstPath, [{ total_count: 1, jobs: [{ ...row, run_attempt: 2 }] }], /requested completed attempt/],
  ]) {
    assert.throws(() => collectVerificationTiming(inputs, read(nativeResponses().set(key, value))), message);
  }
  const responses = nativeResponses();
  let checked = false;
  assert.throws(() => collectVerificationTiming(inputs, key => {
    if (key !== path) return responses.get(key);
    if (checked) return { ...run, status: 'in_progress', run_attempt: 3 };
    checked = true;
    return run;
  }), /changed during capture/);
});

test('requires every supplied native commit identity to match the candidate', () => {
  const originalAttempt = `${path}/attempts/1`;
  const responses = nativeResponses();
  responses.set(path, { ...run, head_commit: { id: sha, sha } });
  responses.set(originalAttempt, { ...responses.get(originalAttempt), head_commit: { sha } });
  const capture = collectVerificationTiming(inputs, key => responses.get(key));
  assert.equal(capture.sourceSha, sha);

  const other = 'b'.repeat(40);
  for (const head_commit of [{ id: sha, sha: other }, { id: other, sha }, {}, []]) {
    const contradictory = new Map(responses).set(path, { ...run, head_commit });
    assert.throws(() => collectVerificationTiming(inputs, key => contradictory.get(key)), /exact candidate/);
  }
  const first = responses.get(originalAttempt);
  responses.set(originalAttempt, { ...first, head_commit: { id: other } });
  assert.throws(() => collectVerificationTiming(inputs, key => responses.get(key)), /original attempt/);
  responses.set(originalAttempt, first);

  let runReads = 0;
  assert.throws(() => collectVerificationTiming(inputs, key => {
    if (key === path && ++runReads === 2) return { ...run, head_commit: { id: other } };
    return responses.get(key);
  }), /changed during capture/);
});

test('accepts job and artifact records only from the requested candidate', () => {
  const other = 'b'.repeat(40);
  const wrongJob = nativeResponses().set(firstPath, [{
    total_count: 1, jobs: [{ ...row, head_sha: other }],
  }]);
  assert.throws(() => collectVerificationTiming(inputs, key => wrongJob.get(key)), /requested completed attempt/);

  for (const workflow_run of [{ id: 8, head_sha: sha }, { id: 7, head_sha: other }, undefined]) {
    const wrongArtifact = nativeResponses().set(`${path}/artifacts?per_page=100`, [{
      total_count: 1, artifacts: [{ id: 17, size_in_bytes: 40, expired: false, workflow_run }],
    }]);
    assert.throws(() => collectVerificationTiming(inputs, key => wrongArtifact.get(key)), /Artifact inventory.*exact candidate/);
  }
});

test('rechecks earlier workflows after the final workflow has been collected', () => {
  const responses = nativeResponses();
  const second = 'repos/owner/repo/actions/runs/8';
  const finalPage = `${second}/artifacts?per_page=100`;
  responses.set(second, { ...run, id: 8, run_attempt: 1 });
  responses.set(`${second}/attempts/1/jobs?per_page=100`, [{ total_count: 0, jobs: [] }]);
  responses.set(finalPage, [{ total_count: 0, artifacts: [] }]);
  let finishedLastRun = false;
  assert.throws(() => collectVerificationTiming({ ...inputs, runIds: [7, 8] }, key => {
    if (key === finalPage) finishedLastRun = true;
    if (key === path && finishedLastRun) return { ...run, status: 'in_progress', run_attempt: 3 };
    return responses.get(key);
  }), /Run 7 changed during capture/);
});

test('classifies executed steps by exact name and retains failed transfer time', () => {
  const responses = nativeResponses();
  const step = { number: 1, name: 'Download build', conclusion: 'failure', started_at: start, completed_at: end };
  responses.set(firstPath, [{ total_count: 1, jobs: [{ ...row, steps: [
    step, { ...step, number: 2, name: 'Download build metadata', conclusion: 'success' },
  ] }] }]);
  const secondPath = `${path}/attempts/2/jobs?per_page=100`;
  responses.set(secondPath, [{ total_count: 1, jobs: [{
    ...row, id: 16, run_attempt: 2, conclusion: 'success',
    steps: [{ ...step, conclusion: 'skipped', started_at: null, completed_at: null }],
  }] }]);
  const stepClasses = { 'Download build': 'artifact-transfer' };
  const capture = collectVerificationTiming({ ...inputs, stepClasses }, key => responses.get(key));
  assert.equal(capture.jobs[0].timedSteps.length, 1);
  assert.deepEqual(capture.jobs[1].timedSteps, []);
  assert.deepEqual(reportVerificationTiming(capture).runnerUsage.timedSteps['artifact-transfer'],
    { count: 1, runnerSeconds: 120 });
  assert.throws(() => collectVerificationTiming({ ...inputs, stepClasses: { 'Download build': 'guess' } },
    key => responses.get(key)), /supported timing categories/);
});

test('separates a later event on the same SHA even while the first cohort is executing', () => {
  const nextTriggerAt = '2026-12-21T10:01:00Z';
  const responses = nativeResponses();
  const capture = collectVerificationTiming({ ...inputs, nextTriggerAt }, key => responses.get(key));
  assert.equal(capture.nextTriggerAt, nextTriggerAt);
  assert.equal(capture.runs[0].completedAt, end);
  const lateRun = { ...capture.runs[0], createdAt: nextTriggerAt };
  assert.throws(() => reportVerificationTiming({ ...capture, runs: [lateRun] }),
    /at or after the next trigger/);
  assert.throws(() => reportVerificationTiming({ ...capture, nextTriggerAt: start }),
    /must follow the measured trigger/);
  assert.throws(() => reportVerificationTiming({ ...capture, nextTriggerAt: '2026-12-21 10:01:00Z' }),
    /Expected a UTC timestamp/);
});

test('rejects a workflow creation timestamp changed on the snapshot reread', () => {
  const responses = nativeResponses();
  let checked = false;
  assert.throws(() => collectVerificationTiming(inputs, key => {
    if (key !== path) return responses.get(key);
    if (checked) return { ...run, created_at: end };
    checked = true;
    return run;
  }), /creation timestamp changed during capture/);
});

test('binds explicit cache observations to completed native dependency steps', () => {
  const responses = nativeResponses();
  const name = 'Restore locked dependencies';
  responses.set(firstPath, [{ total_count: 1, jobs: [{
    ...row, steps: [{ name, number: 3, conclusion: 'success', started_at: start, completed_at: end }],
  }] }]);
  const secondPath = `${path}/attempts/2/jobs?per_page=100`;
  responses.get(secondPath)[0].jobs[0].steps = [];
  const observation = { runId: 7, attempt: 1, jobId: 13, stepNumber: 3, outcome: 'exact-hit' };
  const request = { ...inputs, stepClasses: { [name]: 'dependency-setup' },
    cacheObservations: { sourceSha: sha, steps: [observation] } };
  const capture = options => collectVerificationTiming(options, key => responses.get(key));
  assert.deepEqual(reportVerificationTiming(capture(request)).runnerUsage.cacheSetup,
    { 'exact-hit': { count: 1, runnerSeconds: 120 } });
  assert.equal(capture({ ...request, cacheObservations: undefined }).jobs[0].timedSteps[0].cacheOutcome, undefined);
  for (const steps of [[observation, observation], [{ ...observation, attempt: 2 }],
    [{ ...observation, stepNumber: 99 }], [{ ...observation, outcome: 'fast' }]]) {
    assert.throws(() => capture({ ...request, cacheObservations: { sourceSha: sha, steps } }), /cache/i);
  }
  assert.throws(() => capture({ ...request, cacheObservations: { sourceSha: 'b'.repeat(40), steps: [observation] } }), /cache/i);
  assert.throws(() => capture({ ...request, stepClasses: { [name]: 'artifact-transfer' } }), /cache/i);
});

test('rejects ambiguous native step identities before timing filters can credit a cache hit', () => {
  const responses = nativeResponses();
  const setup = { name: 'Restore', number: 3, conclusion: 'success', started_at: start, completed_at: end };
  const secondPath = `${path}/attempts/2/jobs?per_page=100`;
  responses.get(secondPath)[0].jobs[0].steps = [setup];
  const observation = { runId: 7, attempt: 1, jobId: 13, stepNumber: 3, outcome: 'exact-hit' };
  const capture = steps => {
    responses.set(firstPath, [{ total_count: 1, jobs: [{ ...row, steps }] }]);
    return collectVerificationTiming({ ...inputs, stepClasses: { Restore: 'dependency-setup' },
      cacheObservations: { sourceSha: sha, steps: [observation] } }, key => responses.get(key));
  };
  // Each job has its own step numbering. Only job 13 may receive this hit.
  const valid = capture([setup, { ...setup, number: 4, name: 'Unclassified' }]);
  assert.equal(valid.jobs[0].timedSteps[0].cacheOutcome, 'exact-hit');
  assert.equal(valid.jobs[1].timedSteps[0].cacheOutcome, undefined);
  for (const shadow of [
    { ...setup, name: 'Unclassified' },
    { ...setup, conclusion: 'skipped', started_at: null, completed_at: null },
    { ...setup, number: 0, name: 'Unclassified' },
  ]) {
    assert.throws(() => capture([setup, shadow]), /native step number/);
    assert.throws(() => capture([shadow, setup]), /native step number/);
  }
});

test('does not silently discard artifacts whose expiration state is unknown', () => {
  for (const expired of [undefined, null, 'false', 0]) {
    const responses = nativeResponses();
    responses.get(`${path}/artifacts?per_page=100`)[0].artifacts[1].expired = expired;
    assert.throws(() => collectVerificationTiming(inputs, key => responses.get(key)), /expiration state/);
  }
});
