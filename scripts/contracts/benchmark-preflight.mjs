import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rmdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

const [preparedPath, receiptsPath, outputPath] = process.argv.slice(2);
assert(process.argv.length === 5, 'Expected PREPARED_RECEIPT HISTORICAL_RECEIPTS NEW_OUTPUT_PATH');

const prepared = JSON.parse(readFileSync(preparedPath, 'utf8').replace(/^\uFEFF/, ''));
const worktree = resolve(prepared.worktree);
const run = (command, args) => execFileSync(command, args, {
  cwd: worktree,
  encoding: 'utf8',
  timeout: 15_000,
}).trim();

assert.equal(run('git', ['rev-parse', 'HEAD']), prepared.commit);
assert.equal(run('git', ['status', '--porcelain']), '', 'Expected a clean benchmark worktree');
run('git', ['show', 'HEAD:AGENTS.md']);
run('dotnet', ['--version']);
run(process.execPath, ['--check', 'scripts/contracts/review.mjs']);
assert(!existsSync(outputPath), 'Expected a new receipt destination');
const probe = await mkdtemp(join(dirname(resolve(outputPath)), '.benchmark-preflight-'));
await rmdir(probe);

const receipts = JSON.parse(readFileSync(receiptsPath, 'utf8').replace(/^\uFEFF/, ''));
assert(Array.isArray(receipts) && receipts.length > 0, 'Expected historical session receipts');
for (const receipt of receipts) {
  for (const metric of ['inputTokens', 'outputTokens', 'cachedInputTokens', 'reasoningOutputTokens', 'totalTokens']) {
    assert(Number.isSafeInteger(receipt[metric]) && receipt[metric] >= 0, 'Invalid ' + metric);
  }
  assert.equal(receipt.inputTokens + receipt.outputTokens, receipt.totalTokens);
  assert(receipt.cachedInputTokens <= receipt.inputTokens);
  assert(receipt.reasoningOutputTokens <= receipt.outputTokens);
  assert.equal(typeof receipt.accepted, 'boolean');
}

console.log(JSON.stringify({
  commit: prepared.commit,
  worktree,
  historicalSessions: receipts.length,
  historicalTotalTokens: receipts.reduce((total, receipt) => total + receipt.totalTokens, 0),
  historicalAccepted: receipts.filter((receipt) => receipt.accepted).length,
  nestedApproval: 'unverified',
  independentTelemetry: 'unverified',
  launchAuthorized: false,
}, null, 2));
