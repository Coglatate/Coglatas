// Static evidence only. No code loading, database access or policy evaluation.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const options = new Set(process.argv.slice(2));
for (const flag of options) assert(['--details', '--prior'].includes(flag), 'Unknown option ' + flag);
const manifest = JSON.parse(readFileSync(new URL('../../docs/verification/iam-authorization-inventory.json', import.meta.url), 'utf8'));
const root = resolve(process.cwd());
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
assert.equal(git('rev-parse', '--show-prefix').trim(), '', 'Run from the checkout root');
const tracked = git('ls-files', '-z', 'src', 'frontend/src/app', 'tests/Coglatas.Tests', 'docs/migration/avalonia').split('\0').filter(Boolean);
const files = new Set(tracked);
const source = file => readFileSync(resolve(root, file), 'utf8');
const seen = new Set();
const classes = {};
const locations = {};
for (const row of manifest.paths) {
  const [id, category, target, boundary, writers, facts, effects, anchors] = row;
  assert.equal(row.length, manifest.columns.length, id);
  assert(/^[a-z][a-z0-9.-]+$/.test(id) && !seen.has(id), 'Invalid or duplicate operation ' + id);
  seen.add(id);
  assert(manifest.classes.includes(category), id);
  assert(Object.hasOwn(manifest.targets, target) && Object.hasOwn(manifest.boundaries, boundary), id);
  assert(facts.trim() && effects.trim() && anchors.length > 0 && writers.length > 0, id);
  for (const writer of writers) assert(Object.hasOwn(manifest.writers, writer), id + ': ' + writer);
  classes[category] = (classes[category] ?? 0) + 1;
  locations[id] = anchors.map(anchor => {
    const [, prefix, path, symbol] = /^([A-Z]):([^#]+)#(\w+)$/.exec(anchor) ?? [];
    assert(Object.hasOwn(manifest.sources, prefix), anchor);
    const file = manifest.sources[prefix] + path + (['U', 'R'].includes(prefix) ? '' : '.cs');
    assert(files.has(file), 'Missing file for ' + anchor);
    const line = source(file).split('\n').findIndex(value => value.includes(symbol)) + 1;
    assert(line > 0, 'Missing anchor ' + anchor);
    return file + ':' + line;
  });
}

const { revision, path, operations } = manifest.prior;
if (options.has('--prior')) {
  // First column in the pinned CSV contains unquoted operation IDs.
  const prior = git('show', revision + ':' + path).trim().split(/\r?\n/).slice(1).map(row => row.split(',')[0]);
  assert.equal(new Set(prior).size, operations);
  assert.equal(prior.length, operations);
  for (const id of prior) assert(seen.has(id), 'Missing Phase III mapping ' + id);
}

const rules = {
  roleEnums: /\benum \w+Role\b/,
  directRoleConditions: /(?:==|!=|\bis(?: not)?|\bor|\bcase)\s+\w+Role\.\w+|\b\w+Role\.\w+\s*(?:=>|==|!=)/,
  managerPairs: /\b(Workspace|Group)Role\.Owner\s*(?:or|\|\|\s*\w+\.Role\s*==)\s*\1Role\.Admin/,
  roleHelpers: /\.(CanManage|CanContribute|CanPost)\(\)/,
  authorizationServices: /\bclass \w+AuthorizationService\b/,
  capabilityLiterals: /public const string \w+\s*=\s*"[^"]+"/,
  capabilityReferences: /\bCapabilityKeys\.\w+/,
  projectReferences: /<ProjectReference\b/,
  projectCreateTestDefinitions: /\[(?:Fact|PostgreSqlFact|Theory)\b/,
  registeredClearers: /\.registerProtectedStateClearer\(/,
};
const matches = Object.fromEntries(Object.keys(rules).map(key => [key, []]));
const pilot = ['CanonicalProjectCreateService.cs', 'ProjectCreateAuthority.cs', 'ProjectCreateRoleTemplate.cs',
  'EfCreateIdempotencyCoordinator.Project.cs', 'OrganizationRepositories.cs'];
for (const file of tracked) {
  if (/\/(?:Migrations|Testing|wwwroot)\//.test(file) || /\.(?:spec|stories)\.ts$/.test(file)) continue;
  const names = file.endsWith('.csproj') ? ['projectReferences']
    : file.endsWith('.ts') ? ['registeredClearers']
    : /\/Wpc02CCanonicalProjectCreate[^/]*\.cs$/.test(file) ? ['projectCreateTestDefinitions']
    : file.startsWith('src/') && file.endsWith('.cs') ? ['roleEnums', 'directRoleConditions',
      'managerPairs', 'roleHelpers', 'authorizationServices', 'capabilityReferences']
    : [];
  if (!names.length) continue;
  if (file.endsWith('/CapabilityGrantEvaluator.cs')) names.push('capabilityLiterals');
  const lines = source(file).split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith('//')) continue;
    for (const name of names) if (rules[name].test(line)) matches[name].push(file + ':' + (i + 1));
  }
}
const counts = entries => Object.fromEntries(Object.entries(entries).map(([key, refs]) =>
  [key, { lines: refs.length, files: new Set(refs.map(ref => ref.split(':')[0])).size }]));
const selected = Object.fromEntries(Object.entries(matches).filter(([name]) =>
  ['directRoleConditions', 'managerPairs', 'roleHelpers', 'capabilityReferences'].includes(name))
  .map(([name, refs]) => [name, refs.filter(ref => pilot.some(file => ref.includes('/' + file + ':')))]));
console.log(JSON.stringify({
  head: git('rev-parse', 'HEAD').trim(),
  trackedSourceChanges: Boolean(git('status', '--porcelain', '-uno', '--', 'src', 'frontend/src/app', 'tests/Coglatas.Tests')),
  paths: seen.size, classes, anchors: Object.values(locations).flat().length,
  priorCoverage: options.has('--prior') ? operations : 'NOT_VERIFIED',
  inventory: counts(matches), projectCreateFiles: counts(selected),
  ...(options.has('--details') ? { locations, matches } : {}),
}, null, 2));
