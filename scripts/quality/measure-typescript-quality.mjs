import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from '../../frontend/node_modules/typescript/lib/typescript.js';
import { readOwnedRepositoryText, trustedGitExecutable } from '../ci/verify-sonar-node-coverage.mjs';

const kind = ts.SyntaxKind;
const controlFlow = new Set([
  kind.IfStatement, kind.ForStatement, kind.ForInStatement, kind.ForOfStatement,
  kind.WhileStatement, kind.DoStatement, kind.CatchClause, kind.ConditionalExpression,
]);
const shortCircuit = new Set([kind.AmpersandAmpersandToken, kind.BarBarToken, kind.QuestionQuestionToken]);
const sha256 = input => createHash('sha256').update(input).digest('hex');
const lineAt = (source, position) => source.getLineAndCharacterOfPosition(position).line + 1;

function measureFunction(source, fn) {
  let cyclomatic = 1;
  let cognitive = 0;
  function visit(node, depth) {
    if (ts.isFunctionLike(node)) return;
    const structural = controlFlow.has(node.kind);
    const operator = ts.isBinaryExpression(node) ? node.operatorToken.kind : undefined;
    if (structural || ts.isCaseClause(node) || shortCircuit.has(operator)) cyclomatic++;
    if (structural || ts.isSwitchStatement(node)) cognitive += 1 + depth;
    if (ts.isIfStatement(node) && node.elseStatement && !ts.isIfStatement(node.elseStatement)) cognitive++;
    if (shortCircuit.has(operator) && (!ts.isBinaryExpression(node.parent) ||
      node.parent.operatorToken.kind !== operator)) cognitive++;
    const childDepth = depth + Number(structural || ts.isSwitchStatement(node));
    ts.forEachChild(node, child => visit(child, childDepth));
  }
  for (const parameter of fn.parameters) {
    if (parameter.initializer) visit(parameter.initializer, 0);
  }
  visit(fn.body, 0);
  return { line: lineAt(source, fn.getStart(source)), name: fn.name?.getText(source) ?? '<anonymous>',
    cyclomatic, cognitive };
}

function collectBlock(source, block, occurrences) {
  const first = lineAt(source, block.getStart(source));
  const last = lineAt(source, block.end - 1);
  if (last - first + 1 < 10) return;
  const tokens = [];
  function collect(node) {
    const children = node.getChildren(source);
    if (children.length) children.forEach(collect);
    else if (node.kind !== kind.SyntaxList) tokens.push([node.kind, node.getText(source)]);
  }
  collect(block);
  if (tokens.length < 100) return;
  const digest = sha256(JSON.stringify(tokens));
  if (!occurrences.has(digest)) occurrences.set(digest, []);
  occurrences.get(digest).push({ path: source.fileName, first, last, tokens: tokens.length });
}

export function measureTypescript(sources) {
  assert.ok(sources.size > 0, 'No tracked TypeScript sources');
  const occurrences = new Map();
  const functions = [];
  for (const path of [...sources.keys()].sort()) {
    const source = ts.createSourceFile(path, sources.get(path), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    assert.equal(source.parseDiagnostics.length, 0, 'Unable to parse TypeScript source: ' + path);
    function visit(node) {
      if (ts.isFunctionLike(node) && node.body) functions.push({ path, ...measureFunction(source, node) });
      if (ts.isBlock(node)) collectBlock(source, node, occurrences);
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  const duplicateBlocks = [...occurrences].filter(([, blocks]) => blocks.length > 1)
    .map(([digest, blocks]) => ({ digest, occurrences: blocks }));
  return {
    files: sources.size,
    totals: {
      functions: functions.length,
      cyclomatic: functions.reduce((highest, fn) => Math.max(highest, fn.cyclomatic), 0),
      cognitive: functions.reduce((highest, fn) => Math.max(highest, fn.cognitive), 0),
      duplicateBlocks: duplicateBlocks.reduce((count, group) => count + group.occurrences.length, 0),
    },
    functions,
    duplicateBlocks,
  };
}

export function enforceTypescriptQuality(report, limits) {
  const metrics = ['cyclomatic', 'cognitive', 'duplicateBlocks'];
  assert.ok(limits && typeof limits === 'object' && !Array.isArray(limits), 'Invalid quality limits');
  assert.deepEqual(Object.keys(limits).sort(), metrics.toSorted(), 'Supply each quality limit exactly once');
  for (const metric of metrics) {
    assert.ok(Number.isSafeInteger(limits[metric]) && limits[metric] >= 0, 'Invalid limit: ' + metric);
    assert.ok(Number.isSafeInteger(report.totals[metric]) && report.totals[metric] >= 0, 'Invalid measure: ' + metric);
  }
  return metrics.filter(metric => report.totals[metric] > limits[metric]);
}

function main(limitsPath) {
  const root = realpathSync(new URL('../..', import.meta.url));
  const git = (...args) => execFileSync(trustedGitExecutable(), args, { cwd: root, encoding: 'utf8' });
  git('diff', '--quiet', 'HEAD', '--', 'frontend/src', 'frontend/package-lock.json');
  const revision = git('rev-parse', 'HEAD').trim();
  if (process.env.GITHUB_ACTIONS === 'true') assert.equal(revision, process.env.GITHUB_SHA);
  const lock = JSON.parse(readOwnedRepositoryText(root, 'frontend/package-lock.json'));
  assert.equal(ts.version, lock.packages['node_modules/typescript'].version, 'TypeScript must match the frontend lock');
  const files = git('ls-tree', '-r', '-z', '--name-only', revision, '--', 'frontend/src').split('\0')
    .filter(path => path.endsWith('.ts') && !/\.(?:spec|test|d)\.ts$/.test(path));
  const report = measureTypescript(new Map(files.map(path => [path, readOwnedRepositoryText(root, path)])));
  const calculator = sha256(readFileSync(fileURLToPath(import.meta.url)));
  const limits = limitsPath ? JSON.parse(readFileSync(limitsPath, 'utf8')) : null;
  const exceeded = limitsPath ? enforceTypescriptQuality(report, limits) : [];
  console.log(JSON.stringify({ revision, calculator, typescript: ts.version, platform: process.platform, limits,
    disposition: limitsPath ? (exceeded.length ? 'FAIL' : 'PASS') : 'MEASURED', exceeded, ...report }, null, 2));
  if (exceeded.length) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assert.ok(process.argv.length <= 3, 'Usage: node scripts/quality/measure-typescript-quality.mjs [limits.json]');
  main(process.argv[2]);
}
