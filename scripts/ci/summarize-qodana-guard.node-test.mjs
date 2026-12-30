import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { summarizeQodanaGuard } from './summarize-qodana-guard.mjs';

const run = {
  revision: '54dd6adb65d407fd900d12c78d61261023584f4b',
  runId: 52100394768,
  attempt: 1,
  jobs: [],
};
const ruleRegressions = [
  { ruleId: 'CSharp14OverloadResolutionWithSpanBreakingChange', budget: 39, current: 40, delta: 1 },
  { ruleId: 'UseWithExpressionToCopyRecord', budget: 0, current: 1, delta: 1 },
];
const allowed = new Set(ruleRegressions.map(({ ruleId }) => ruleId));
const jobs = [
  [161101384339, 'Qodana Community from main artifacts / Qodana Community / .NET'],
  [161101385026, 'Qodana Cloud from main artifacts'],
].map(([id, name]) => ({
  id, name, conclusion: 'failure',
  steps: [{ name: 'Guard Qodana findings and project model', conclusion: 'failure' }],
  guardSummary: {
    modelFailures: 0, criticalFindings: 0, criticalThreshold: 0,
    unresolvedSymbols: 0, unresolvedThreshold: 0,
    unresolvedAffectedFiles: 0, unresolvedFileThreshold: 0,
    ruleRegressions,
    sarifPath: '/private/synthetic.sarif',
  },
}));

test('groups the observed Main #1032 rule deltas and retains both failed jobs', () => {
  const result = summarizeQodanaGuard([{ ...run, jobs }], allowed);
  assert.equal(result.jobs.length, 2);
  assert.deepEqual(result.jobs.map(({ conclusion }) => conclusion), ['failure', 'failure']);
  assert.equal(result.failures.length, 1);
  assert.deepEqual(result.failures[0].jobIds, jobs.map(({ id }) => id));
  assert.deepEqual(result.failures[0].ruleDeltas, ruleRegressions.map(({ ruleId, ...fields }) => ({
    rule: ruleId, ...fields,
  })));
  assert.equal(result.jobs[0].evidenceUrl,
    'https://github.com/Coglatate/Coglatas/actions/runs/52100394768/job/161101384339');
  assert.deepEqual(result, summarizeQodanaGuard([{ ...run, jobs: [...jobs].reverse() }], allowed));
});

test('retains retry, missing evidence, cancellation, skip and earlier guard failures', () => {
  const differentJobs = [
    { ...jobs[0], guardSummary: undefined },
    { ...jobs[1], guardSummary: { ...jobs[1].guardSummary, modelFailures: 1 } },
    { ...jobs[0], id: 161101385027, conclusion: 'cancelled', steps: [] },
    { ...jobs[1], id: 161101385028, conclusion: 'skipped', steps: [] },
  ];
  const result = summarizeQodanaGuard([
    { ...run, attempt: 2, jobs: differentJobs },
    { ...run, jobs },
  ], allowed);
  assert.deepEqual(result.jobs.slice(2).map(({ attempt, conclusion, evidence, category }) =>
    [attempt, conclusion, evidence, category]), [
    [2, 'failure', 'missing', undefined],
    [2, 'failure', 'present', 'project-model-or-threshold'],
    [2, 'cancelled', 'not-applicable', undefined],
    [2, 'skipped', 'not-applicable', undefined],
  ]);
  assert.equal(result.failures.length, 1);
  assert.equal(summarizeQodanaGuard([{ ...run, jobs }, { ...run, attempt: 2, jobs }], allowed)
    .failures.length, 2);
});

test('redacts unreviewed rule IDs, arbitrary fields and malformed input excerpts', () => {
  const privateJobs = jobs.map((job) => ({
    ...job, html_url: 'private-link', guardSummary: {
      ...job.guardSummary,
      ruleRegressions: [{ ...ruleRegressions[0], ruleId: 'private-rule' }],
    },
  }));
  const path = fileURLToPath(new URL('./summarize-qodana-guard.mjs', import.meta.url));
  const output = spawnSync(process.execPath, [path], {
    input: JSON.stringify([{ ...run, jobs: privateJobs }]), encoding: 'utf8',
  });
  assert.equal(output.status, 0, output.stderr);
  assert.doesNotMatch(output.stdout, /private/u);
  const result = JSON.parse(output.stdout);
  assert.equal(result.failures.length, 2);
  assert.equal(result.failures[0].omittedRuleCount, 1);
  const malformed = spawnSync(process.execPath, [path], { input: 'private input', encoding: 'utf8' });
  assert.equal(malformed.status, 1);
  assert.equal(malformed.stdout, '');
  assert.doesNotMatch(malformed.stderr, /private/u);
});
