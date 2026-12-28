import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const workflows = {
  A: 'Use the handwritten workflow. Inspect the implementation and existing consumer models.',
  B: 'Use targeted contract extraction and structural comparison. Keep consumers handwritten.',
  C: 'Use targeted contract extraction and isolated TypeScript DTOs. Keep C# handwritten.',
  D: 'Use targeted contract extraction and isolated C# read DTOs. Keep write intent and adapters application-owned.',
  E: 'Use both isolated generators behind the same native ports. Preserve explicit mutation adapters.',
};

// Pin task wording and acceptance criteria independently of workflow selection.
const tasks = {
  response: 'Add an optional Task response field. Existing callers must still accept a response where it is absent.',
  request: 'Require a new request field in the isolated Task PATCH fixture. Verify that the previous shape is reported as breaking.',
  shared: 'Add an optional field to the shared Task API error DTO. Identify all affected operations and preserve existing error mappings.',
  validation: 'Add a maximum progress value to the Task PATCH fixture. Verify the boundary values and distinguish schema validation from business validation.',
  error: 'Declare a 503 error in the Task PATCH fixture. Update consumer handling and preserve existing 200 and 409 branches.',
  endpoint: 'Add a synthetic read endpoint to the qualification sample. Verify a unique ID and declared success response.',
  handler: 'Rename the Task PATCH handler without changing its route or explicit metadata. Verify the exported contract and generated-client operation identity.',
  pagination: 'Require pageSize in the Task activity fixture. Identify the consumer break and verify the revised call shape.',
  mutation: 'Disallow clearing goal in the isolated Task mutation fixture. Keep omission, explicit null and explicit values distinct in the adapter.',
  adapter: 'Replace the Workspace dashboard projection behind the same application port. Check the same projection assertions through both implementations.',
  diagnose: 'Start with a generated Task request that round-trips missing and explicit null goal properties. Identify the boundary that loses presence and demonstrate an explicit adapter.',
  review: 'Review a proposed Task operation ID rename with unchanged method and path. Report wire and generated-source impact separately.',
};

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--list') {
  console.log(JSON.stringify({ workflows, tasks }, null, 2));
  process.exit(0);
}

const [workflow, task, revision, directory] = args;
assert(
  args.length === 4 && Object.hasOwn(workflows, workflow) && Object.hasOwn(tasks, task),
  'Expected WORKFLOW TASK BASE_REVISION NEW_WORKTREE. Use --list for available workflows and tasks.',
);
const git = (...parameters) => execFileSync('git', parameters, { encoding: 'utf8' }).trim();
const commit = git('rev-parse', '--verify', '--end-of-options', revision + '^{commit}');
const worktree = resolve(directory);
execFileSync('git', ['worktree', 'add', '--detach', '--', worktree, commit], {
  stdio: ['ignore', 'ignore', 'inherit'],
});

console.log(JSON.stringify({
  workflow,
  task,
  commit,
  worktree,
  prompt: [tasks[task], workflows[workflow], 'Keep experimental edits inside this worktree. Record implementation and verification results.'],
  measured: {
    inputTokens: null,
    cachedInputTokens: null,
    outputTokens: null,
    reasoningTokens: null,
    totalTokens: null,
    agentTurns: null,
    toolCalls: null,
    filesRead: null,
    contextBytes: null,
    handwrittenChangedLines: null,
    generatedChangedLines: null,
    implementationMs: null,
    verificationMs: null,
    correctionAttempts: null,
    testFailures: null,
    humanReviewMs: null,
    compatibilityRegressions: null,
  },
}, null, 2));
