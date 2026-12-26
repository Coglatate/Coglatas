import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { reconcileSecurityExecutions } from './reconcile-security-executions.mjs';

const repository = 'repos/Coglatate/Coglatas';
const inventory = [
  { id: 'osv-full-inventory', workflow: 'osv-scanner.yml', dueTime: '02:43:00' },
  { id: 'trivy-repository', workflow: 'trivy-repository.yml', dueTime: '03:07:00' },
];

function github(path, paginate = false) {
  const args = paginate ? ['api', '--paginate', '--slurp', path] : ['api', path];
  return JSON.parse(execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 }));
}

export function collectScheduledSecurityExecutions({ day, sha, asOf }, read = github) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^[0-9a-f]{40}$/.test(sha) ||
      !Number.isFinite(Date.parse(asOf)) || new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day) {
    throw new Error('Expected a UTC date, candidate SHA and observation time.');
  }
  const upperBound = Date.parse(asOf);
  const expectations = [];
  const executions = [];
  const unavailable = [];
  for (const { id, workflow, dueTime } of inventory) {
    const dueAt = `${day}T${dueTime}Z`;
    const deadline = new Date(Date.parse(dueAt) + 86400000).toISOString();
    expectations.push({ id, sha, dueAt, deadline, applicability: 'required' });
    if (Date.parse(dueAt) > upperBound) continue;

    const created = encodeURIComponent(`${dueAt}..${deadline}`);
    try {
      const pages = read(`${repository}/actions/workflows/${workflow}/runs?branch=main&event=schedule&created=${created}&per_page=100`, true);
      for (const run of pages.flatMap(page => page.workflow_runs)) {
        if (run.event !== 'schedule' || run.head_branch !== 'main' || run.path !== `.github/workflows/${workflow}`) {
          throw new Error('Unexpected scheduled workflow identity.');
        }
        const createdAt = Date.parse(run.created_at);
        if (createdAt < Date.parse(dueAt) || createdAt >= Date.parse(deadline) || createdAt > upperBound) continue;
        for (let attempt = 1; attempt <= run.run_attempt; attempt++) {
          const native = read(`${repository}/actions/runs/${run.id}/attempts/${attempt}`);
          if (native.id !== run.id || native.run_attempt !== attempt || native.head_sha !== run.head_sha) {
            throw new Error('Unexpected run attempt identity.');
          }
          const attemptStartedAt = native.run_started_at ?? native.created_at;
          if (Date.parse(attemptStartedAt) > upperBound) continue;
          const completed = native.status === 'completed' && Date.parse(native.updated_at) <= upperBound;
          const outcome = completed ? ({
            success: 'pass', cancelled: 'cancelled', skipped: 'skipped',
          }[native.conclusion] ?? 'unclassified-failure') : 'running';
          executions.push({
            checkId: id, runId: run.id, attempt, sha: native.head_sha, createdAt: attemptStartedAt,
            completedAt: completed ? native.updated_at : null, outcome,
          });
        }
      }
    } catch {
      unavailable.push(id);
    }
  }
  const report = reconcileSecurityExecutions({
    asOf, providerAvailable: true,
    expectations: expectations.map(check => ({ ...check, providerAvailable: !unavailable.includes(check.id) })),
    executions, exceptions: [],
  });
  return { ...report, unavailable };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [day, sha, asOf = new Date().toISOString()] = process.argv.slice(2);
  console.log(JSON.stringify(collectScheduledSecurityExecutions({ day, sha, asOf }), null, 2));
}
