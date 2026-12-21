import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const outcomes = new Set(['pass', 'failure', 'unclassified-failure', 'tool-error', 'cancelled', 'skipped', 'running']);
const shaPattern = /^[0-9a-f]{40}$/;

function instant(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value) ||
      !Number.isFinite(Date.parse(value))) {
    throw new Error('Expected a UTC timestamp.');
  }
  return Date.parse(value);
}

// The capture identifies an expected event, including its applicability, independently of Actions.
export function reconcileSecurityExecutions({ asOf, providerAvailable, expectations, executions, exceptions }) {
  const observedAt = instant(asOf);
  if (typeof providerAvailable !== 'boolean') throw new Error('Missing provider observation.');

  const expectedIds = new Set(expectations.map(check => check.id));
  if (expectedIds.size !== expectations.length) throw new Error('Duplicate expected check identity.');
  const received = new Map(expectations.map(check => [check.id, []]));
  const recordedAttempts = new Set();
  for (const execution of executions) {
    const { checkId, runId, attempt, sha, createdAt, completedAt, outcome } = execution;
    const key = `${checkId}/${runId}/${attempt}`;
    if (!received.has(checkId) || recordedAttempts.has(key) ||
        !Number.isSafeInteger(runId) || runId < 1 || !Number.isSafeInteger(attempt) || attempt < 1 ||
        !shaPattern.test(sha) || !outcomes.has(outcome)) {
      throw new Error('Invalid or duplicate attempt evidence.');
    }
    recordedAttempts.add(key);
    const created = instant(createdAt);
    const completed = completedAt === null ? null : instant(completedAt);
    if (created > observedAt || (outcome === 'running') !== (completed === null) ||
        (completed !== null && (completed < created || completed > observedAt))) {
      throw new Error('Attempt timestamps are inconsistent with the observation.');
    }
    received.get(checkId).push({ runId, attempt, sha, createdAt, completedAt, outcome });
  }

  const checks = expectations.map(({ id, sha, dueAt, deadline, applicability, reason, providerAvailable: checkAvailable }) => {
    const due = instant(dueAt);
    const lastAllowed = instant(deadline);
    if (!shaPattern.test(sha) || lastAllowed < due || !['required', 'not-applicable'].includes(applicability)) {
      throw new Error('Invalid expected check.');
    }
    const attempts = received.get(id).sort((left, right) =>
      instant(left.createdAt) - instant(right.createdAt) || left.runId - right.runId || left.attempt - right.attempt);
    const current = attempts.filter(attempt => attempt.sha === sha && instant(attempt.createdAt) >= due);
    const latest = current.at(-1);
    if (applicability === 'not-applicable') {
      if (typeof reason !== 'string' || !reason.trim()) throw new Error('An applicability reason is required.');
      return { id, sha, status: 'not-applicable', reason, attempts };
    }
    const retriedAfterFailure = latest?.outcome === 'pass' && current.some(attempt =>
      attempt.runId === latest.runId && attempt.attempt < latest.attempt &&
      ['failure', 'unclassified-failure'].includes(attempt.outcome));
    let status;
    if (!providerAvailable || checkAvailable === false) status = 'provider-unavailable';
    else if (!latest) status = attempts.length ? 'stale' : observedAt >= lastAllowed ? 'missed' : 'awaiting';
    else if (latest.outcome === 'pass' && instant(latest.completedAt) > lastAllowed) status = 'late-pass';
    else if (retriedAfterFailure) status = 'retry-pass-after-failure';
    else status = latest.outcome;
    return { id, sha, status, retriedAfterFailure: Boolean(retriedAfterFailure), attempts };
  });

  const today = asOf.slice(0, 10);
  const exceptionStatus = exceptions.map(({ id, expiresOn }) => {
    if (typeof expiresOn !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(expiresOn) ||
        new Date(instant(`${expiresOn}T00:00:00Z`)).toISOString().slice(0, 10) !== expiresOn) {
      throw new Error('Expected an exception expiry date in UTC.');
    }
    return { id, expiresOn, status: today > expiresOn ? 'expired' : 'active' };
  });
  return { asOf, checks, exceptions: exceptionStatus };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const capture = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  console.log(JSON.stringify(reconcileSecurityExecutions(capture), null, 2));
}
