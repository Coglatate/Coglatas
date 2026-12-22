import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { staticSuiteFiles } from './frontend-execution-evidence.mjs';

const playwright = fileURLToPath(new URL('../../node_modules/@playwright/test/cli.js', import.meta.url));
const environment = {
  ...process.env,
  CI: 'true',
  PLAYWRIGHT_SKIP_BUILD: '1',
  COGLATAS_FRONTEND_EXECUTION_EVIDENCE: '0',
  COGLATAS_PUBLIC_HTTPS_SMOKE: '0',
};

function* identities(suites) {
  for (const suite of suites) {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) {
        assert.ok(typeof test.projectId === 'string' && test.projectId && typeof spec.id === 'string' && spec.id);
        assert.ok(['passed', 'skipped'].includes(test.expectedStatus));
        yield JSON.stringify([test.projectId, spec.id, test.expectedStatus]);
      }
    }
    yield* identities(suite.suites ?? []);
  }
}

function discover(shard = []) {
  const args = [playwright, 'test', ...staticSuiteFiles, '--config=playwright.config.ts', '--list', '--reporter=json', ...shard];
  let output;
  try {
    output = JSON.parse(execFileSync(process.execPath, args, {
      env: environment, encoding: 'utf8', timeout: 30_000, maxBuffer: 8 * 1024 * 1024,
    }));
  } catch {
    throw new Error('Playwright shard discovery failed.');
  }
  assert.equal(output.errors.length, 0);
  const ids = [...identities(output.suites)];
  const unique = new Set(ids);
  assert.ok(unique.size && unique.size === ids.length);
  return unique;
}

const full = discover();
const first = discover(['--shard=1/2']);
const second = discover(['--shard=2/2']);
const union = first.union(second);
assert.equal(first.intersection(second).size, 0);
assert.ok(union.isSubsetOf(full) && full.isSubsetOf(union));

const digest = ids => createHash('sha256').update(JSON.stringify([...ids].sort())).digest('hex');
assert.notEqual(digest(union.difference(new Set([second.values().next().value]))), digest(full));
console.log(JSON.stringify({
  full: full.size, shards: [first.size, second.size],
  rosterSha256: digest(full), unionSha256: digest(union),
}));
