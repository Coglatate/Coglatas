import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isAbsolute, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

const validStatus = new Set(['passed', 'skipped', 'todo']);
const lanes = ['control', 'first', 'second'];

function requireEvidence(condition, message) {
  if (!condition) throw new Error(message);
}

function validateIdentity({ sourceSha, runId, runAttempt }) {
  requireEvidence([sourceSha, runId, runAttempt].every(value => typeof value === 'string') &&
    /^[a-f0-9]{40}$/.test(sourceSha) && /^[1-9][0-9]*$/.test(runId) &&
    /^[1-9][0-9]*$/.test(runAttempt), 'Expected the native source, run, and attempt identifiers.');
}

export function buildVitestReceipt(report, frontendRoot, identity, lane) {
  validateIdentity(identity);
  requireEvidence(lanes.includes(lane), 'Unknown Vitest qualification lane.');
  requireEvidence(report.success === true && report.numFailedTests === 0 && report.numFailedTestSuites === 0 &&
    Array.isArray(report.testResults) && report.testResults.length > 0, 'Expected a successful Vitest report with suites.');

  const rows = new Map();
  const files = new Set();
  const counts = { passed: 0, skipped: 0, todo: 0 };
  for (const suite of report.testResults) {
    requireEvidence(typeof suite.name === 'string' && isAbsolute(suite.name), 'Expected an absolute suite path.');
    const file = relative(frontendRoot, suite.name).replaceAll('\\', '/');
    requireEvidence(file && !isAbsolute(file) && file !== '..' && !file.startsWith('../') && !files.has(file),
      'Expected a unique suite inside the frontend workspace.');
    files.add(file);
    requireEvidence(suite.status === 'passed' && Array.isArray(suite.assertionResults) && suite.assertionResults.length > 0,
      'Expected a successful nonempty Vitest suite.');
    for (const test of suite.assertionResults) {
      requireEvidence(typeof test.fullName === 'string' && test.fullName.length > 0 && validStatus.has(test.status),
        'Expected a named test with a final passing, skipped, or todo outcome.');
      const testId = createHash('sha256').update(JSON.stringify([file, test.fullName])).digest('hex');
      const key = `${testId}:${test.status}`;
      rows.set(key, (rows.get(key) ?? 0) + 1);
      counts[test.status]++;
    }
  }

  requireEvidence(report.numPassedTests === counts.passed && report.numPendingTests === counts.skipped &&
    report.numTodoTests === counts.todo && report.numTotalTests === counts.passed + counts.skipped + counts.todo && counts.passed > 0,
    'Vitest report totals differ from the observed results.');
  return { ...identity, lane, rows: [...rows].sort(([a], [b]) => a.localeCompare(b)) };
}

export function compareVitestReceipts(receipts, identity) {
  validateIdentity(identity);
  requireEvidence(receipts.length === lanes.length, 'Expected the control and both Vitest shards.');
  const [control, first, second] = receipts.map((receipt, index) => {
    requireEvidence(receipt.sourceSha === identity.sourceSha && receipt.runId === identity.runId &&
      receipt.runAttempt === identity.runAttempt && receipt.lane === lanes[index], 'Unexpected Vitest receipt identity.');
    requireEvidence(Array.isArray(receipt.rows) && receipt.rows.length > 0 && receipt.rows.length <= 50_000,
      'Expected a bounded nonempty Vitest receipt.');
    const rows = new Map();
    for (const row of receipt.rows) {
      requireEvidence(Array.isArray(row) && row.length === 2 && typeof row[0] === 'string' &&
        /^[a-f0-9]{64}:(passed|skipped|todo)$/.test(row[0]) && Number.isSafeInteger(row[1]) &&
        row[1] > 0 && row[1] <= 50_000 && !rows.has(row[0]), 'Invalid or duplicate Vitest receipt row.');
      rows.set(...row);
    }
    return rows;
  });
  const firstIds = new Set([...first.keys()].map(key => key.split(':')[0]));
  requireEvidence([...second.keys()].every(key => !firstIds.has(key.split(':')[0])), 'Vitest shards overlap.');
  const combined = new Map([...first, ...second]);
  requireEvidence(combined.size === control.size && [...control].every(([key, count]) => combined.get(key) === count),
    'Vitest shards differ from the control in identities, outcomes, or multiplicity.');
  const totals = { passed: 0, skipped: 0, todo: 0 };
  for (const [key, count] of control) totals[key.split(':')[1]] += count;
  return { ...totals, total: totals.passed + totals.skipped + totals.todo };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , mode, ...args] = process.argv;
  requireEvidence((mode === 'emit' || mode === 'compare') && args.length === 3,
    'Expected emit with report, workspace and lane, or compare with control and two receipts.');
  const identity = { sourceSha: process.env.GITHUB_SHA, runId: process.env.GITHUB_RUN_ID, runAttempt: process.env.GITHUB_RUN_ATTEMPT };
  const readJson = path => JSON.parse(readFileSync(path, 'utf8'));
  const result = mode === 'emit'
    ? buildVitestReceipt(readJson(args[0]), args[1], identity, args[2])
    : compareVitestReceipts(args.map(readJson), identity);
  console.log(JSON.stringify(result));
}
