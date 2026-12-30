import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const repository = 'https://github.com/Coglatate/Coglatas';
const guardStep = 'Guard Qodana findings and project model';
const lanes = new Map([
  ['Qodana Community from main artifacts / Qodana Community / .NET', 'community'],
  ['Qodana Cloud from main artifacts', 'cloud'],
]);
const conclusions = new Set(['success', 'failure', 'cancelled', 'skipped', 'timed_out',
  'neutral', 'action_required', 'stale', 'startup_failure', null]);
const count = (value) => Number.isSafeInteger(value) && value >= 0;

function classifyGuard(job, step, summary, allowedRules) {
  if (job.conclusion !== 'failure' || step?.conclusion !== 'failure') {
    return { evidence: 'not-applicable' };
  }
  if (!summary) {
    return { evidence: 'missing' };
  }

  const thresholds = [
    ['criticalFindings', 'criticalThreshold'],
    ['unresolvedSymbols', 'unresolvedThreshold'],
    ['unresolvedAffectedFiles', 'unresolvedFileThreshold'],
  ];
  if (!count(summary.modelFailures) ||
      !thresholds.every((pair) => pair.every((field) => count(summary[field]))) ||
      !Array.isArray(summary.ruleRegressions)) {
    return { evidence: 'invalid' };
  }
  // Match the guard's exit order before attributing a failure to the ratchet.
  if (summary.modelFailures > 0 || thresholds.some(([actual, limit]) => summary[actual] > summary[limit])) {
    return { evidence: 'present', category: 'project-model-or-threshold' };
  }

  const ruleDeltas = [];
  const seen = new Set();
  for (const row of summary.ruleRegressions) {
    if (typeof row?.ruleId !== 'string' || seen.has(row.ruleId) ||
        !count(row.current) || !count(row.budget) ||
        row.current <= row.budget || row.delta !== row.current - row.budget) {
      return { evidence: 'invalid' };
    }
    seen.add(row.ruleId);
    if (allowedRules.has(row.ruleId)) {
      ruleDeltas.push({ rule: row.ruleId, budget: row.budget, current: row.current, delta: row.delta });
    }
  }
  if (seen.size === 0) {
    return { evidence: 'unattributed' };
  }
  ruleDeltas.sort((left, right) => left.rule < right.rule ? -1 : Number(left.rule > right.rule));
  return {
    evidence: 'present',
    category: 'rule-budget',
    ruleDeltas,
    omittedRuleCount: seen.size - ruleDeltas.length,
  };
}

export function summarizeQodanaGuard(runs, allowedRules) {
  const jobs = [];
  const groups = new Map();
  const seenJobs = new Set();
  for (const { revision, runId, attempt, jobs: runJobs } of runs) {
    if (typeof revision !== 'string' || !/^[a-f0-9]{40}$/u.test(revision) ||
        ![runId, attempt].every((value) => count(value) && value > 0)) {
      throw new Error('Invalid run identity.');
    }
    for (const job of runJobs) {
      const lane = lanes.get(job.name);
      if (!lane) continue;
      const step = job.steps.find(({ name }) => name === guardStep);
      if (!count(job.id) || job.id === 0 || !conclusions.has(job.conclusion) ||
          (step && !conclusions.has(step.conclusion))) {
        throw new Error('Invalid job identity or conclusion.');
      }
      const identity = JSON.stringify([revision, runId, attempt, job.id]);
      if (seenJobs.has(identity)) throw new Error('Duplicate job identity.');
      seenJobs.add(identity);
      const classification = classifyGuard(job, step, job.guardSummary, allowedRules);
      const record = {
        revision, runId, attempt, jobId: job.id, lane, tool: 'Qodana',
        conclusion: job.conclusion, step: step ? guardStep : null,
        stepConclusion: step?.conclusion ?? null,
        evidenceUrl: `${repository}/actions/runs/${runId}/job/${job.id}`,
        ...classification,
      };
      jobs.push(record);
      if (record.category !== 'rule-budget') continue;
      // If rule IDs were withheld, there is insufficient evidence for grouping.
      const key = JSON.stringify([revision, runId, attempt, record.ruleDeltas,
        record.omittedRuleCount ? job.id : null]);
      const group = groups.get(key) ?? {
        revision, runId, attempt, tool: 'Qodana', category: record.category,
        ruleDeltas: record.ruleDeltas, omittedRuleCount: record.omittedRuleCount, jobIds: [],
      };
      group.jobIds.push(job.id);
      groups.set(key, group);
    }
  }
  const compareRuns = (left, right) => left.runId - right.runId || left.attempt - right.attempt ||
    (left.revision < right.revision ? -1 : Number(left.revision > right.revision));
  jobs.sort((left, right) => compareRuns(left, right) || left.jobId - right.jobId);
  const failures = [...groups.values()];
  for (const group of failures) group.jobIds.sort((left, right) => left - right);
  failures.sort((left, right) => compareRuns(left, right) || left.jobIds[0] - right.jobIds[0]);
  return { jobs, failures };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const baseline = JSON.parse(readFileSync(new URL('../quality/qodana-rule-baseline.json', import.meta.url), 'utf8'));
    // This reviewed zero-budget rule is absent from the baseline on some revisions.
    const allowedRules = new Set([...Object.keys(baseline.ruleBudgets), 'UseWithExpressionToCopyRecord']);
    const runs = JSON.parse(readFileSync(0, 'utf8'));
    process.stdout.write(JSON.stringify(summarizeQodanaGuard(runs, allowedRules), null, 2) + '\n');
  } catch {
    // Parsing errors may contain private input excerpts.
    console.error('Unable to summarize the supplied Qodana guard evidence.');
    process.exitCode = 1;
  }
}
