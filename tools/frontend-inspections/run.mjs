import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { ESLint } from 'eslint';
import sarifFormatter from '@microsoft/eslint-formatter-sarif';
import stylelint from 'stylelint';

const toolRoot = fileURLToPath(new URL('./', import.meta.url));
const repoRoot = path.resolve(toolRoot, '../..');
const artifactsRoot = path.join(repoRoot, 'artifacts', 'frontend-inspections');
const baselinePath = path.join(toolRoot, 'baseline.json');
const enforce = process.argv.includes('--enforce');
const updateBaseline = process.argv.includes('--update-baseline');
const verbose = process.argv.includes('--verbose');
const baselineVersion = 1,
  emptyCount = 0,
  nativeSchemaVersion = 1;
const baselineStrategy = 'rule-count';

if (enforce && updateBaseline) {
  throw new Error('Use --enforce and --update-baseline separately.');
}

await mkdir(artifactsRoot, { recursive: true });

function countRules(findings) {
  const counts = new Map();
  for (const rule of findings) {
    counts.set(rule, (counts.get(rule) ?? 0) + 1);
  }
  return Object.fromEntries([...counts.entries()].sort(([left], [right]) => left.localeCompare(right)));
}

function findRegressions(currentCounts, baselineCounts) {
  return Object.entries(currentCounts)
    .flatMap(([rule, currentCount]) => {
      const baselineCount = baselineCounts[rule] ?? 0;
      if (currentCount <= baselineCount) {
        return [];
      }
      return [{
        rule,
        currentCount,
        baselineCount,
        delta: currentCount - baselineCount
      }];
    })
    .sort((left, right) => right.delta - left.delta || left.rule.localeCompare(right.rule));
}

function validateCountMap(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Frontend lint baseline contains an invalid ${label} map.`);
  }
  for (const [rule, count] of Object.entries(value)) {
    if (!rule || !Number.isInteger(count) || count < 0) {
      throw new Error(`Frontend lint baseline contains an invalid ${label} entry.`);
    }
  }
  return value;
}

async function loadBaseline() {
  let baseline;
  try {
    baseline = JSON.parse(await readFile(baselinePath, 'utf8'));
  } catch (error) {
    throw new Error(`Unable to read frontend lint baseline at ${baselinePath}.`, { cause: error });
  }

  if (baseline.version !== baselineVersion || baseline.strategy !== baselineStrategy) {
    throw new Error(
      `Unsupported frontend lint baseline format: version=${baseline.version}, strategy=${baseline.strategy}`
    );
  }

  return {
    eslint: validateCountMap(baseline.eslint, 'eslint'),
    stylelint: validateCountMap(baseline.stylelint, 'stylelint')
  };
}

function printRegressions(label, regressions) {
  if (regressions.length === 0) {
    return;
  }

  console.error(`${label}: ${regressions.length} rule debt-ceiling regression(s).`);
  for (const regression of regressions.slice(0, 50)) {
    console.error(
      `- ${regression.rule}: +${regression.delta} ` +
        `(current=${regression.currentCount}, baseline=${regression.baselineCount})`
    );
  }
  if (regressions.length > 50) {
    console.error(`- ... ${regressions.length - 50} additional rule regression(s) omitted.`);
  }
}

const baseline = enforce ? await loadBaseline() : null;
const git = (...args) => execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' });
const revision = git('rev-parse', 'HEAD').trim();
if (process.env.GITHUB_ACTIONS === 'true' &&
    (revision !== process.env.GITHUB_SHA || git('status', '--porcelain', '--untracked-files=no'))) {
  throw new Error('Inspection must use an unmodified event checkout.');
}
const tracked = [...new Set(git('ls-files', '-z').split('\0').filter(Boolean))].sort();
const repoPath = file => path.relative(repoRoot, file).split(path.sep).join('/');

function requireRoster(tool, expected, actual) {
  const sorted = [...actual].sort();
  if (!expected.length || JSON.stringify(expected) !== JSON.stringify(sorted)) {
    const missing = expected.filter(file => !sorted.includes(file));
    const unexpected = sorted.filter((file, index) => !expected.includes(file) || sorted[index - 1] === file);
    throw new Error(`${tool} returned an incomplete file roster. Missing: ${missing.join(', ')}. Unexpected or duplicate: ${unexpected.join(', ')}.`);
  }
}

const eslint = new ESLint({
  cwd: repoRoot,
  overrideConfigFile: path.join(toolRoot, 'eslint.config.mjs'),
  errorOnUnmatchedPattern: false
});

const eslintTargets = [];
for (const file of tracked) {
  const applicable = /\.[cm]?js$/.test(file) || /^([^/]+\.ts|(?:frontend|tests)\/.*\.ts|frontend\/.*\.html)$/.test(file);
  if (applicable && !(await eslint.isPathIgnored(file))) eslintTargets.push(file);
}
const eslintStart = performance.now();
const eslintResults = [];
const batchSize = 64;
for (let start = 0; start < eslintTargets.length; start += batchSize) {
  const batch = eslintTargets.slice(start, start + batchSize);
  const batchStart = performance.now();
  console.log(`ESLint starting ${batch.length} files from ${batch[0]} through ${batch.at(-1)}.`);
  const results = await eslint.lintFiles(batch.map(file => path.join(repoRoot, file)));
  requireRoster('ESLint batch', batch, results.map(result => repoPath(result.filePath)));
  eslintResults.push(...results);
  console.log(`ESLint completed ${eslintResults.length}/${eslintTargets.length} files in ${Math.round(performance.now() - batchStart)} ms for this batch.`);
}
requireRoster('ESLint', eslintTargets, eslintResults.map(result => repoPath(result.filePath)));
console.log(`ESLint analyzed ${eslintTargets.length} files in ${Math.round(performance.now() - eslintStart)} ms.`);
// Preserve native ESLint messages as the authoritative ratchet denominator.
await writeFile(
  path.join(artifactsRoot, 'eslint-native.json'),
  JSON.stringify({
    files: eslintResults.map((result) => ({
      messages: result.messages.map((message) => ({
        fatal: message.fatal === true,
        ruleId: message.ruleId ?? null,
        severity: message.severity
      })),
      path: repoPath(result.filePath)
    })),
    schema: nativeSchemaVersion
  }),
  'utf8'
);

if (eslintResults.length === emptyCount) {
  throw new Error('ESLint returned no analyzed files; inspection cannot qualify.');
}
const stylish = await eslint.loadFormatter('stylish');
const stylishOutput = stylish.format(eslintResults);
if (verbose && stylishOutput) {
  console.log(stylishOutput);
}
await writeFile(path.join(artifactsRoot, 'eslint.sarif'), sarifFormatter(eslintResults), 'utf8');

const eslintFatalErrors = eslintResults.flatMap((result) =>
  result.messages
    .filter((message) => message.fatal)
    .map((message) => ({
      filePath: result.filePath,
      line: message.line,
      column: message.column,
      message: message.message
    }))
);
await writeFile(
  path.join(artifactsRoot, 'fatal-errors.json'),
  JSON.stringify(eslintFatalErrors, null, 2),
  'utf8'
);

const eslintFindingRules = eslintResults.flatMap((result) =>
  result.messages
    .filter((message) => !message.fatal)
    .map((message) => message.ruleId ?? '<unknown>')
);
const eslintFatalCount = eslintFatalErrors.length;
const eslintFindingCount = eslintFindingRules.length + eslintFatalCount;

const styleStart = performance.now();
const styleTargets = tracked.filter(file => /\.(?:css|scss)$/.test(file));
const stylelintResult = await stylelint.lint({
  cwd: repoRoot,
  files: styleTargets.map(file => path.join(repoRoot, file)),
  configFile: path.join(toolRoot, 'stylelint.config.mjs'),
  formatter: 'verbose'
});
const styleAnalyzed = stylelintResult.results.filter(result => !result.ignored);
requireRoster('Stylelint', styleTargets, stylelintResult.results.map(result => repoPath(result.source)));
console.log(`Stylelint analyzed ${styleAnalyzed.length} files in ${Math.round(performance.now() - styleStart)} ms.`);
if (verbose && stylelintResult.report) {
  console.log(stylelintResult.report);
}
if (stylelintResult.results.length === emptyCount || !stylelintResult.results.some((result) => !result.ignored)) {
  throw new Error('Stylelint returned no analyzed files; inspection cannot qualify.');
}
const serializableStylelintResults = styleAnalyzed.map((result) => ({
    source: result.source,
    path: repoPath(result.source),
    warnings: result.warnings,
    deprecations: result.deprecations,
    invalidOptionWarnings: result.invalidOptionWarnings,
    parseErrors: result.parseErrors
  })),
  stylelintFatalCount = stylelintResult.results.reduce((count, result) =>
    count + (result.invalidOptionWarnings?.length ?? emptyCount) + (result.parseErrors?.length ?? emptyCount), emptyCount);
await writeFile(
  path.join(artifactsRoot, 'stylelint.json'),
  JSON.stringify(serializableStylelintResults, null, 2),
  'utf8'
);

const stylelintFindingRules = stylelintResult.results.flatMap((result) =>
  result.warnings.map((warning) => warning.rule ?? '<unknown>')
);
const stylelintFindingCount = stylelintFindingRules.length;

const currentCounts = {
  eslint: countRules(eslintFindingRules),
  stylelint: countRules(stylelintFindingRules)
};

if (updateBaseline) {
  const nextBaseline = {
    version: baselineVersion,
    strategy: baselineStrategy,
    ...currentCounts
  };
  await writeFile(baselinePath, `${JSON.stringify(nextBaseline)}\n`, 'utf8');
  console.log(`Updated frontend lint baseline: ${baselinePath}`);
}

const eslintRegressions = baseline ? findRegressions(currentCounts.eslint, baseline.eslint) : [];
const stylelintRegressions = baseline
  ? findRegressions(currentCounts.stylelint, baseline.stylelint)
  : [];
const regressionGroupCount = eslintRegressions.length + stylelintRegressions.length;

await writeFile(
  path.join(artifactsRoot, 'summary.json'),
  JSON.stringify(
    {
      baselineRegressionRules: regressionGroupCount,
      eslintFatalErrors: eslintFatalCount,
      eslintFiles: eslintResults.length,
      eslintFindings: eslintFindingCount,
      mode: updateBaseline ? 'baseline-update' : enforce ? 'enforce' : 'inventory',
      stylelintFatalErrors: stylelintFatalCount,
      stylelintFiles: stylelintResult.results.filter((result) => !result.ignored).length,
      stylelintFindings: stylelintFindingCount
    },
    null,
    2
  ),
  'utf8'
);

console.log(
  `Frontend inspection summary: ESLint=${eslintFindingCount}, Stylelint=${stylelintFindingCount}, ` +
    `baseline regression rules=${regressionGroupCount}, ` +
    `mode=${updateBaseline ? 'baseline-update' : enforce ? 'enforce' : 'inventory'}`
);

if (eslintFatalCount > emptyCount || stylelintFatalCount > emptyCount) {
  console.error(`Fatal inspection errors: ESLint=${eslintFatalCount}, Stylelint=${stylelintFatalCount}.`);
  process.exitCode = 2;
} else if (enforce && regressionGroupCount > 0) {
  printRegressions('ESLint', eslintRegressions);
  printRegressions('Stylelint', stylelintRegressions);
  process.exitCode = 1;
}

const evidenceFiles = ['eslint-native.json', 'eslint.sarif', 'stylelint.json', 'fatal-errors.json', 'summary.json'];
const digest = async file => createHash('sha256').update(await readFile(file)).digest('hex');
const reports = Object.fromEntries(await Promise.all(evidenceFiles.map(async file =>
  [file, await digest(path.join(artifactsRoot, file))])));
const locks = Object.fromEntries(await Promise.all(
  ['package-lock.json', 'frontend/package-lock.json', 'tools/frontend-inspections/package-lock.json']
    .map(async file => [file, await digest(path.join(repoRoot, file))])));
await writeFile(path.join(artifactsRoot, 'execution.json'), JSON.stringify({
  schema: 1,
  revision,
  run: process.env.GITHUB_RUN_ID ?? null,
  attempt: process.env.GITHUB_RUN_ATTEMPT ?? null,
  node: process.version,
  locks,
  mode: enforce ? 'enforce' : 'inventory',
  exit: process.exitCode ?? 0,
  baseline: await digest(baselinePath),
  eslint: eslintTargets,
  stylelint: styleAnalyzed.map(result => repoPath(result.source)).sort(),
  reports
}, null, 2) + '\n', { flag: 'wx' });
