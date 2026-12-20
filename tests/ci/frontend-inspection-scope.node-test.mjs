import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { relative, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { nonSourceGlobs } from '../../tools/frontend-inspections/scope.mjs';

const toolRoot = fileURLToPath(new URL('../../tools/frontend-inspections/', import.meta.url));
const repoRoot = resolve(toolRoot, '../..');
const require = createRequire(resolve(toolRoot, 'package.json'));
const { ESLint } = require('eslint');
const stylelint = require('stylelint');
const configFile = resolve(toolRoot, 'stylelint.config.mjs');
const legacyStyle = 'coglatas-frontend/src/styles.scss';
const activeStyles = [
  'frontend/src/styles.scss',
  'frontend/src/app/features/artifacts/report-reader-page/report-reader-page.component.scss'
];

void test('Stylelint discovery excludes legacy styles but preserves active product styles', async () => {
  const report = await stylelint.lint({
    cwd: repoRoot,
    files: ['coglatas-frontend/src/**/*.{css,scss}', ...activeStyles],
    globbyOptions: { ignore: [...nonSourceGlobs] },
    configFile
  });
  const analyzed = report.results.map((result) => relative(repoRoot, result.source).replaceAll('\\', '/'));
  assert.deepEqual(analyzed.sort(), [...activeStyles].sort());
  assert.ok(report.results.every((result) => !result.ignored));
});

void test('Stylelint config alone excludes legacy source from direct API calls', async () => {
  const report = await stylelint.lint({
    cwd: repoRoot,
    files: [legacyStyle, ...activeStyles],
    configFile
  });
  const results = new Map(report.results.map((result) => [
    relative(repoRoot, result.source).replaceAll('\\', '/'), result
  ]));
  assert.equal(results.size, activeStyles.length + 1);
  assert.equal(results.get(legacyStyle)?.ignored, true);
  assert.equal(results.get(legacyStyle).warnings.length, 0);
  for (const source of activeStyles) {
    assert.ok(results.has(source));
    assert.equal(Boolean(results.get(source).ignored), false);
  }
});

void test('ESLint retains active product, tests and CI/security code', async () => {
  const eslint = new ESLint({
    cwd: repoRoot,
    overrideConfigFile: resolve(toolRoot, 'eslint.config.mjs')
  });
  for (const source of [
    'coglatas-frontend/src/app/app.ts',
    'src/Coglatas.Web/wwwroot/generated.js',
    'frontend/dist/coglatas-web/generated.js',
    'frontend/coverage/report.js',
    'artifacts/frontend-inspections/generated.js',
    '.tmp/generated.js',
    'frontend/node_modules/example/index.js'
  ]) {
    assert.equal(await eslint.isPathIgnored(source), true, source);
  }
  for (const source of [
    'frontend/public/coglatas-ui-preferences.js',
    'frontend/src/app/features/aq/aq-description.ts',
    'frontend/src/app/features/aq/aq-description-view.spec.ts',
    'frontend/src/app/features/artifacts/artifact-detail-page/artifact-detail-page.component.ts',
    'tests/ui/angular-smoke.spec.ts',
    'tests/aq-acceptance/survey-authoring.spec.ts',
    'scripts/ci/verify-npm-lockfile.mjs',
    'scripts/security/sec-arch-kafka-acls.mjs'
  ]) {
    assert.equal(await eslint.isPathIgnored(source), false, source);
  }
});
