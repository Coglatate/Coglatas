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

// Inputs describe one admitted trigger cohort. Callers reconcile applicable runs
// before setting complete, including separating later ready-for-review events.
export function reportVerificationTiming({ tier, triggeredAt, complete, runs }) {
  if (!Object.hasOwn(elapsedTargetsSeconds, tier)) throw new Error('Unknown verification tier.');
  if (typeof complete !== 'boolean' || !Array.isArray(runs)) throw new Error('Invalid cohort.');
  const start = timestamp(triggeredAt);
  const targetSeconds = elapsedTargetsSeconds[tier];
  const identities = new Set();
  const completions = runs.map(run => {
    if (!Number.isSafeInteger(run.id) || run.id <= 0 || identities.has(run.id)) {
      throw new Error('Expected unique native run IDs.');
    }
    identities.add(run.id);
    if (run.completedAt === null) return null;
    const end = timestamp(run.completedAt);
    if (end < start) throw new Error('A run completed before its trigger.');
    return end;
  });
  if (!complete || completions.length === 0 || completions.includes(null)) {
    return { tier, targetSeconds, elapsedSeconds: null, timing: 'inconclusive' };
  }
  const elapsedSeconds = (completions.reduce((last, end) => Math.max(last, end), start) - start) / 1000;
  const timing = targetSeconds === null ? 'observed' : elapsedSeconds <= targetSeconds ? 'within-target' : 'over-target';
  return { tier, targetSeconds, elapsedSeconds, timing };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cohort = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  console.log(JSON.stringify(reportVerificationTiming(cohort), null, 2));
}
