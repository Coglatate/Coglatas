import assert from 'node:assert/strict';
import test from 'node:test';
import { reportVerificationTiming, summarizeVerificationTiming } from './report-verification-timing.mjs';

const cohort = {
  tier: 'push',
  triggeredAt: '2026-12-20T00:00:00Z',
  complete: true,
  runs: [
    { id: 1, completedAt: '2026-12-20T00:20:00Z' },
    { id: 2, completedAt: '2026-12-20T00:30:00Z' },
  ],
};

test('summarizes complete candidates with nearest-rank percentiles and capture counts', () => {
  const second = { ...cohort, runs: [{ id: 3, completedAt: '2026-12-20T00:42:00Z' }] };
  const third = { ...cohort, runs: [{ id: 4, completedAt: null }] };
  const job = {
    id: 100, runId: 1, attempt: 1, conclusion: 'failure', createdAt: '2026-12-20T00:00:00Z',
    startedAt: '2026-12-20T00:00:10Z', completedAt: '2026-12-20T00:01:00Z',
  };
  const jobs = [job, { ...job, id: 101, attempt: 2, conclusion: 'success' }];
  const result = summarizeVerificationTiming([second, { ...cohort, jobs }, third]);
  assert.equal(result.cohortCount, 3);
  assert.equal(result.inconclusiveCount, 1);
  assert.equal(result.overTargetCount, 1);
  assert.deepEqual(result.elapsedSeconds, { count: 2, p50: 1800, p95: 2520 });
  assert.deepEqual(result.runnerSeconds, { count: 1, p50: 100, p95: 100 });
  assert.deepEqual(result.laterAttemptRunnerSeconds, { count: 1, p50: 50, p95: 50 });
  assert.deepEqual(result.jobCreationToStartSeconds, { count: 1, p50: 20, p95: 20 });
  assert.deepEqual(result.firstAttempt, { cohortCount: 1, completed: 1, failed: 1, cancelled: 0, failureRate: 1 });
  assert.deepEqual(summarizeVerificationTiming([third]).elapsedSeconds, { count: 0, p50: null, p95: null });
});

test('stage percentiles include captured zero work and exclude cohorts without step evidence', () => {
  const captured = (id, timedSteps) => ({
    ...cohort,
    runs: [{ id, completedAt: '2026-12-20T00:30:00Z' }],
    jobs: [{
      id, runId: id, attempt: 1,
      createdAt: '2026-12-20T00:00:00Z', startedAt: '2026-12-20T00:00:00Z',
      completedAt: '2026-12-20T00:05:00Z', timedSteps,
    }],
  });
  const download = {
    number: 1, kind: 'artifact-transfer',
    startedAt: '2026-12-20T00:01:00Z', completedAt: '2026-12-20T00:01:09Z',
  };
  const result = summarizeVerificationTiming([cohort, captured(3, []), captured(4, [download]), captured(5)]);
  assert.deepEqual(result.timedStepRunnerSeconds, {
    'artifact-transfer': { count: 2, p50: 0, p95: 9 },
    'dependency-setup': { count: 2, p50: 0, p95: 0 },
  });
});

test('rejects duplicate run membership and mixed budgets', () => {
  assert.throws(() => summarizeVerificationTiming([cohort, { ...cohort, complete: false }]), /multiple timing cohorts/);
  assert.throws(() => summarizeVerificationTiming([cohort, { ...cohort, tier: 'nightly' }]), /independently/);
});

test('first workflow attempt remains distinct from the final result and runner outcomes', () => {
  function withResults(id, ...conclusions) {
    return {
      ...cohort,
      runs: conclusions.map((firstAttemptConclusion, index) => ({
        id: id + index, completedAt: '2026-12-20T00:30:00Z', firstAttemptConclusion,
      })),
    };
  }
  const cases = [
    withResults(10, 'success', 'skipped'),
    withResults(20, 'timed_out', 'cancelled'),
    withResults(30, 'success', 'cancelled'),
    withResults(40, 'skipped'),
  ];
  assert.deepEqual(cases.map(candidate => reportVerificationTiming(candidate).firstWorkflowAttempt),
    ['success', 'failure', 'cancelled', 'skipped']);
  assert.deepEqual(summarizeVerificationTiming([...cases, cohort]).firstWorkflowAttempt,
    { cohortCount: 4, success: 1, failure: 1, cancelled: 1, skipped: 1, failureRate: 0.5 });
  assert.throws(() => reportVerificationTiming(withResults(50, 'success', undefined)), /every captured workflow/);
});

test('reports slow workflow admission even when another workflow starts immediately', () => {
  const runs = cohort.runs.map(run => ({ ...run, createdAt: cohort.triggeredAt }));
  runs.push({ id: 3, createdAt: cohort.triggeredAt, completedAt: '2026-12-20T00:00:03Z' });
  const fast = {
    id: 100, runId: 1, attempt: 1, createdAt: '2026-12-20T00:00:01Z',
    startedAt: '2026-12-20T00:00:02Z', completedAt: '2026-12-20T00:01:00Z',
  };
  const slow = {
    ...fast, id: 101, runId: 2, createdAt: '2026-12-20T00:13:38Z',
    startedAt: '2026-12-20T00:13:40Z', completedAt: '2026-12-20T00:29:00Z',
  };
  const jobs = [fast, slow];
  const usage = reportVerificationTiming({ ...cohort, runs, jobs }).runnerUsage;
  assert.equal(usage.triggerToFirstRunnerJobCreationSeconds, 1);
  assert.equal(usage.jobCreationToStartSeconds, 3);
  assert.deepEqual(usage.workflowAdmission, {
    workflowsWithoutCapturedJobs: 1,
    seconds: { count: 2, p50: 1, p95: 818 },
    longest: { runId: 2, workflowCreationToFirstJobCreationSeconds: 818 },
  });
  assert.throws(() => reportVerificationTiming({
    ...cohort, jobs, runs: [runs[0], { ...runs[1], createdAt: '2026-12-20T00:13:39Z' }],
  }), /outside its cohort/);
});

test('Push uses the last applicable completion and includes the trigger interval', () => {
  assert.deepEqual(reportVerificationTiming(cohort), {
    tier: 'push', targetSeconds: 1800, elapsedSeconds: 1800, timing: 'within-target',
  });
  const runs = [...cohort.runs, { id: 3, completedAt: '2026-12-20T00:30:01Z' }];
  assert.equal(reportVerificationTiming({ ...cohort, runs }).timing, 'over-target');
});

test('Nightly has a six-hour target and Weekly only reports observed elapsed time', () => {
  const runs = [{ id: 1, completedAt: '2026-12-20T06:00:01Z' }];
  assert.equal(reportVerificationTiming({ ...cohort, tier: 'nightly', runs }).timing, 'over-target');
  assert.deepEqual(reportVerificationTiming({ ...cohort, tier: 'weekly', runs }), {
    tier: 'weekly', targetSeconds: null, elapsedSeconds: 21601, timing: 'observed',
  });
});

test('unknown or unfinished evidence cannot establish timing compliance', () => {
  for (const change of [
    { complete: false },
    { runs: [] },
    { runs: [{ id: 1, completedAt: null }] },
  ]) {
    assert.equal(reportVerificationTiming({ ...cohort, ...change }).timing, 'inconclusive');
  }
  assert.throws(() => reportVerificationTiming({ ...cohort, runs: [cohort.runs[0], cohort.runs[0]] }), /unique/);
  assert.throws(() => reportVerificationTiming({
    ...cohort, runs: [{ id: 1, completedAt: '2026-12-19T23:59:59Z' }],
  }), /before its trigger/);
});

test('attributes selected steps to their jobs and sums overlapping transfer time', () => {
  const artifact = {
    number: 3, kind: 'artifact-transfer', startedAt: '2026-12-20T00:00:01Z', completedAt: '2026-12-20T00:00:21Z',
  };
  const dependency = {
    number: 4, kind: 'dependency-setup', startedAt: '2026-12-20T00:00:21Z', completedAt: '2026-12-20T00:00:31Z',
  };
  const job = {
    id: 100, runId: 1, attempt: 1, createdAt: '2026-12-20T00:00:00Z',
    startedAt: '2026-12-20T00:00:01Z', completedAt: '2026-12-20T00:01:00Z', timedSteps: [artifact, dependency],
  };
  const second = { ...job, id: 101, timedSteps: [artifact] };
  const usage = reportVerificationTiming({ ...cohort, jobs: [job, second] }).runnerUsage;
  assert.deepEqual(usage.timedSteps, {
    'artifact-transfer': { count: 2, runnerSeconds: 40 },
    'dependency-setup': { count: 1, runnerSeconds: 10 },
  });
  for (const timedSteps of [undefined, [artifact, artifact], [{ ...artifact, completedAt: cohort.runs[0].completedAt }]]) {
    assert.throws(() => reportVerificationTiming({ ...cohort, jobs: [job, { ...second, timedSteps }] }), /timed step|step number/i);
  }
});

test('first-attempt reliability preserves failures after retries and reports cancellations separately', () => {
  const job = {
    id: 100, runId: 1, attempt: 1,
    createdAt: '2026-12-20T00:00:00Z',
    startedAt: '2026-12-20T00:00:01Z',
    completedAt: '2026-12-20T00:01:00Z',
  };
  const jobs = [
    { ...job, conclusion: 'timed_out' },
    { ...job, id: 101, attempt: 2, conclusion: 'success' },
    { ...job, id: 102, conclusion: 'success' },
    { ...job, id: 103, conclusion: 'cancelled' },
  ];
  assert.deepEqual(reportVerificationTiming({ ...cohort, jobs }).runnerUsage.firstAttempt, {
    completed: 2, failed: 1, cancelled: 1, failureRate: 0.5,
  });
  assert.equal(reportVerificationTiming({ ...cohort, jobs: [jobs[3]] }).runnerUsage.firstAttempt.failureRate, null);
  assert.throws(() => reportVerificationTiming({ ...cohort, jobs: [job, jobs[0]] }), /unique/);
  assert.throws(() => reportVerificationTiming({ ...cohort, jobs: [job, jobs[1]] }), /terminal execution conclusion/);
});

test('reports time to first failed job independently of total wall time and retry', () => {
  const job = {
    runId: 1, attempt: 1, createdAt: '2026-12-20T00:00:00Z',
    startedAt: '2026-12-20T00:00:00Z',
  };
  const jobs = [
    { ...job, id: 100, conclusion: 'cancelled', completedAt: '2026-12-20T00:00:01Z' },
    { ...job, id: 101, conclusion: 'failure', attempt: 2, completedAt: '2026-12-20T00:00:10Z' },
    { ...job, id: 102, conclusion: 'failure', completedAt: '2026-12-20T00:03:00Z' },
    { ...job, id: 103, conclusion: 'timed_out', completedAt: '2026-12-20T00:02:00Z' },
  ];
  const report = reportVerificationTiming({ ...cohort, jobs });
  assert.equal(report.runnerUsage.firstAttemptFailureFeedbackSeconds, 120);
  assert.equal(report.elapsedSeconds, 1800);
  const withoutFailure = { ...cohort, runs: [{ ...cohort.runs[0], id: 3 }],
    jobs: [{ ...jobs[0], runId: 3 }] };
  assert.equal(reportVerificationTiming(withoutFailure).runnerUsage.firstAttemptFailureFeedbackSeconds, null);
  assert.deepEqual(summarizeVerificationTiming([{ ...cohort, jobs }, withoutFailure]).firstAttemptFailureFeedbackSeconds,
    { count: 1, p50: 120, p95: 120 });
});

test('parallel runner cost and later attempts are independent of wall-clock compliance', () => {
  const job = {
    id: 100, runId: 1, attempt: 1,
    createdAt: '2026-12-20T00:00:01Z',
    startedAt: '2026-12-20T00:00:10Z',
    completedAt: '2026-12-20T00:20:00Z',
  };
  const retry = {
    ...job, id: 200, runId: 2, attempt: 2,
    createdAt: '2026-12-20T00:10:00Z',
    startedAt: '2026-12-20T00:10:20Z',
    completedAt: '2026-12-20T00:30:00Z',
  };
  const result = reportVerificationTiming({ ...cohort, jobs: [job, retry] });
  assert.equal(result.timing, 'within-target');
  assert.equal(result.elapsedSeconds, 1800);
  assert.deepEqual(result.runnerUsage, {
    count: 2, runnerSeconds: 2370, laterAttemptRunnerSeconds: 1180, jobCreationToStartSeconds: 29,
    triggerToFirstRunnerJobCreationSeconds: 1, lastRunnerJobCompletionToResultSeconds: 0,
    wallClockWithRunnerExecutionSeconds: 1790, wallClockWithoutRunnerExecutionSeconds: 10,
    peakConcurrentRunnerJobs: 2,
  });
  assert.throws(() => reportVerificationTiming({ ...cohort, jobs: [job, job] }), /unique runner jobs/);
  assert.throws(() => reportVerificationTiming({
    ...cohort, jobs: [{ ...job, runId: 99 }],
  }), /cohort run/);
  assert.throws(() => reportVerificationTiming({
    ...cohort, jobs: [{ ...job, startedAt: '2026-12-20T00:00:00Z' }],
  }), /out of order/);
});

test('runner wall-clock coverage handles disjoint jobs and completion after the last job', () => {
  const jobs = [
    {
      id: 200, runId: 2, attempt: 1,
      createdAt: '2026-12-20T00:15:00Z',
      startedAt: '2026-12-20T00:16:00Z',
      completedAt: '2026-12-20T00:24:00Z',
    },
    {
      id: 100, runId: 1, attempt: 1,
      createdAt: '2026-12-20T00:01:00Z',
      startedAt: '2026-12-20T00:02:00Z',
      completedAt: '2026-12-20T00:10:00Z',
    },
  ];
  const { runnerUsage } = reportVerificationTiming({ ...cohort, jobs });
  assert.equal(runnerUsage.wallClockWithRunnerExecutionSeconds, 960);
  assert.equal(runnerUsage.wallClockWithoutRunnerExecutionSeconds, 840);
  assert.equal(runnerUsage.jobCreationToStartSeconds, 120);
  assert.equal(runnerUsage.triggerToFirstRunnerJobCreationSeconds, 60);
  assert.equal(runnerUsage.lastRunnerJobCompletionToResultSeconds, 360);
  assert.equal(runnerUsage.peakConcurrentRunnerJobs, 1);
  const boundary = { ...jobs[0], createdAt: jobs[1].completedAt, startedAt: jobs[1].completedAt };
  assert.equal(reportVerificationTiming({ ...cohort, jobs: [jobs[1], boundary] }).runnerUsage.peakConcurrentRunnerJobs, 1);
});

test('retained artifact accounting preserves empty captures and rejects unknown or duplicate artifacts', () => {
  const artifacts = [{ id: 101, runId: 1, sizeBytes: 1200 }, { id: 102, runId: 2, sizeBytes: 500 }];
  const report = reportVerificationTiming({ ...cohort, artifacts });
  assert.deepEqual(report.retainedArtifacts, { count: 2, bytes: 1700 });
  assert.deepEqual(reportVerificationTiming({ ...cohort, artifacts: [] }).retainedArtifacts, { count: 0, bytes: 0 });
  assert.equal(reportVerificationTiming(cohort).retainedArtifacts, undefined);
  assert.deepEqual(summarizeVerificationTiming([{ ...cohort, artifacts }]).retainedArtifactBytes, { count: 1, p50: 1700, p95: 1700 });
  for (const invalid of [[artifacts[0], artifacts[0]], [{ ...artifacts[0], runId: 3 }], [{ ...artifacts[0], sizeBytes: -1 }]]) {
    assert.throws(() => reportVerificationTiming({ ...cohort, artifacts: invalid }), /unique artifacts/);
  }
});

test('cache setup accounts separately for native hits, disabled caches and missing observations', () => {
  const job = {
    id: 100, runId: 1, attempt: 1,
    createdAt: '2026-12-20T00:01:00Z', startedAt: '2026-12-20T00:02:00Z',
    completedAt: '2026-12-20T00:10:00Z',
  };
  const setup = {
    number: 1, kind: 'dependency-setup',
    startedAt: '2026-12-20T00:02:00Z', completedAt: '2026-12-20T00:02:16Z',
  };
  const report = timedSteps => reportVerificationTiming({
    ...cohort, jobs: [{ ...job, timedSteps }],
  }).runnerUsage;
  const steps = [
    { ...setup, cacheOutcome: 'exact-hit' },
    { ...setup, number: 2, completedAt: '2026-12-20T00:02:06Z', cacheOutcome: 'disabled' },
    { ...setup, number: 3 },
  ];
  assert.deepEqual(report(steps).cacheSetup, {
    'exact-hit': { count: 1, runnerSeconds: 16 },
    disabled: { count: 1, runnerSeconds: 6 },
  });
  assert.equal(report(steps).timedSteps['dependency-setup'].runnerSeconds, 38);
  assert.equal(report([setup]).cacheSetup, undefined);
  assert.throws(() => report([{ ...setup, cacheOutcome: 'fast' }]), /cache outcome/);
  assert.throws(() => report([{ ...steps[0], kind: 'artifact-transfer' }]), /cache outcome/);
});

test('summarizes observed cache outcomes without classifying unobserved dependency steps', () => {
  const observed = (runId, cacheOutcome, completedAt) => ({
    ...cohort,
    runs: [{ id: runId, completedAt: '2026-12-20T00:30:00Z' }],
    jobs: [{
      id: runId * 100, runId, attempt: 1,
      createdAt: '2026-12-20T00:01:00Z', startedAt: '2026-12-20T00:02:00Z',
      completedAt: '2026-12-20T00:10:00Z',
      timedSteps: [{ number: 1, kind: 'dependency-setup', cacheOutcome,
        startedAt: '2026-12-20T00:02:00Z', completedAt }],
    }],
  });
  const unobserved = observed(4, undefined, '2026-12-20T00:02:50Z');
  const summary = summarizeVerificationTiming([
    observed(1, 'exact-hit', '2026-12-20T00:02:05Z'),
    observed(2, 'exact-hit', '2026-12-20T00:02:08Z'),
    observed(3, 'miss', '2026-12-20T00:02:40Z'),
    unobserved,
  ]);
  assert.deepEqual(summary.cacheSetup, {
    'exact-hit': { count: 2, runnerSeconds: 13 },
    miss: { count: 1, runnerSeconds: 40 },
  });
  assert.equal(summarizeVerificationTiming([unobserved]).cacheSetup, undefined);
});

test('the backend Push and ready-for-review replays use independent trigger intervals', () => {
  const push = reportVerificationTiming({
    tier: 'push',
    triggeredAt: '2026-12-20T05:17:49Z',
    complete: true,
    runs: [
      { id: 50585166783, completedAt: '2026-12-20T05:20:03Z' },
      { id: 50585171580, completedAt: '2026-12-20T05:17:57Z' },
      { id: 50585171605, completedAt: '2026-12-20T05:30:57Z' },
    ],
  });
  assert.equal(push.elapsedSeconds, 788);
  assert.equal(push.timing, 'within-target');

  // The later review signal used the same head SHA after a ready-for-review event.
  const review = reportVerificationTiming({
    tier: 'push',
    triggeredAt: '2026-12-20T08:11:13Z',
    complete: true,
    runs: [{ id: 50600339968, completedAt: '2026-12-20T08:11:21Z' }],
  });
  assert.equal(review.elapsedSeconds, 8);
});

test('the observed critical chain follows the last finishing prerequisite through a parallel fan-in', () => {
  function runner(id, dependencies, start, end, runId = 1, attempt = 1) {
    return {
      id, runId, attempt, dependencyJobIds: dependencies,
      createdAt: `2026-12-20T00:${start}:00Z`, startedAt: `2026-12-20T00:${start}:00Z`,
      completedAt: `2026-12-20T00:${end}:00Z`,
    };
  }
  const build = runner(100, [], '01', '04');
  const backend = runner(101, [100], '05', '17');
  const security = runner(102, [100], '06', '26');
  const verdict = runner(103, [101, 102], '27', '28');
  const unrelated = runner(104, [], '01', '25', 2);
  const runs = [1, 2].map(id => ({ id, completedAt: '2026-12-20T00:30:00Z' }));
  const report = jobs => reportVerificationTiming({ ...cohort, runs, jobs }).runnerUsage.observedRunnerCriticalChain;
  assert.deepEqual(report([verdict, backend, unrelated, security, build]), {
    runId: 1, attempt: 1, jobIds: [100, 102, 103],
    elapsedSeconds: 1620, executionSeconds: 1440, betweenJobsSeconds: 180,
  });
  for (const dependencyJobIds of [undefined, [102, 102], [999], [104], [103]]) {
    assert.throws(() => report([{ ...verdict, dependencyJobIds }, backend, unrelated, security, build]), /dependency/i);
  }
  assert.throws(() => report([runner(100, [101], '01', '01'), runner(101, [100], '01', '01')]), /cycle/i);
  assert.throws(() => report([{ ...verdict, attempt: 2 }, backend, security, build]), /same workflow attempt/i);
});

test('manual, merge queue, main and release keep separate elapsed samples', () => {
  for (const tier of ['manual', 'merge-queue', 'main', 'release']) {
    const report = reportVerificationTiming({ ...cohort, tier });
    assert.equal(report.tier, tier);
    assert.equal(report.targetSeconds, null);
    assert.equal(report.timing, 'observed');
  }
});

test('rejects impossible UTC dates and hour rollovers before reporting elapsed time', () => {
  for (const completedAt of ['2026-02-29T00:00:00Z', '2026-04-31T00:00:00Z', '2026-12-20T24:00:00Z']) {
    assert.throws(() => reportVerificationTiming({
      ...cohort, triggeredAt: '2026-02-28T00:00:00Z', runs: [{ id: 1, completedAt }],
    }), /Invalid UTC timestamp/);
  }
  assert.equal(reportVerificationTiming({
    ...cohort, triggeredAt: '2028-02-28T23:59:59.100000Z',
    runs: [{ id: 1, completedAt: '2028-02-29T00:00:00.100000Z' }],
  }).elapsedSeconds, 1);
});

test('rejects alternate UTC spellings and excess fractional precision', () => {
  for (const completedAt of [
    '2026-12-20 00:00:01Z',
    '20261220T000001Z',
    '2026-W51-7T00:00:01Z',
    '2026-12-20T00:00Z',
    '2026-12-20T00:00:01.1234567Z',
  ]) {
    assert.throws(() => reportVerificationTiming({
      ...cohort, triggeredAt: '2026-12-20T00:00:00Z', runs: [{ id: 1, completedAt }],
    }), /Expected a UTC timestamp/);
  }
});

test('summarizes critical chains only for cohorts with complete dependency evidence', () => {
  const observed = (runId, minutes) => ({
    ...cohort,
    runs: [{ id: runId, completedAt: '2026-12-20T00:30:00Z' }],
    jobs: [{
      id: runId * 100, runId, attempt: 1, dependencyJobIds: [],
      createdAt: '2026-12-20T00:01:00Z', startedAt: '2026-12-20T00:02:00Z',
      completedAt: `2026-12-20T00:${minutes}:00Z`,
    }],
  });
  const withoutDependencies = { ...cohort, runs: [{ id: 3, completedAt: '2026-12-20T00:30:00Z' }] };
  const summary = summarizeVerificationTiming([observed(1, '12'), observed(2, '22'), withoutDependencies]);
  assert.deepEqual(summary.observedRunnerCriticalChainSeconds, {
    elapsed: { count: 2, p50: 600, p95: 1200 },
    execution: { count: 2, p50: 600, p95: 1200 },
    betweenJobs: { count: 2, p50: 0, p95: 0 },
  });
  assert.equal(summarizeVerificationTiming([withoutDependencies]).observedRunnerCriticalChainSeconds, undefined);
});
