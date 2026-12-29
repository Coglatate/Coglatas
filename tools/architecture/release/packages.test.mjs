import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

// Use a private local feed of generated tarballs. No credentials or registry required.
const root = mkdtempSync(join(tmpdir(), 'ck-packages-'));
const json = (dir, file) => JSON.parse(readFileSync(join(dir, file), 'utf8'));
function writePackage(dir, fields, code) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ private: true, ...fields }));
  if (code) writeFileSync(join(dir, 'index.js'), code);
}
function npm(cwd, ...args) {
  const flags = ['--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--cache', '.cache'];
  const windows = process.platform === 'win32';
  const cmd = windows ? process.execPath : 'npm';
  const cli = windows ? [join(dirname(cmd), 'node_modules/npm/bin/npm-cli.js')] : [];
  return execFileSync(cmd, [...cli, ...args, ...flags], {
    cwd, encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe']
  });
}
const cases = [
  ['1.0.0', '1.0.0', { event: 'changed', columns: ['id'], api: 'id' }],
  ['1.1.0', '1.1.0', { event: 'changed', columns: ['id', 'note'], api: 'id', note: true }],
  ['2.0.0', '1.1.0', { event: 'replaced', columns: ['key'], api: 'key' }]
];
function pack([version, codec, shape]) {
  const dir = join(root, 'provider-' + version);
  writePackage(join(dir, 'node_modules/ck-codec'), { name: 'ck-codec', version: codec },
    'exports.decode = input => JSON.parse(input)');
  writePackage(dir, {
    name: 'ck-contract', version, dependencies: { 'ck-codec': codec }, bundledDependencies: ['ck-codec']
  }, [
    'const shape = ' + JSON.stringify(shape),
    'const decode = require("ck-codec").decode',
    'exports.read = () => ({[shape.api]: 1, ...(shape.note ? {note:"text"} : {})})',
    'exports.event = () => ({type:shape.event, ...exports.read()})',
    'exports.columns = shape.columns',
    'exports.patch = text => { const v = decode(text)',
    '  return !Object.hasOwn(v,"note") ? "retain" : v.note === null ? "clear" : v.note }'
  ].join('\n'));
  const [receipt] = JSON.parse(npm(dir, 'pack', '--json', '--pack-destination', '..'));
  const bytes = readFileSync(join(root, receipt.filename));
  assert.equal(receipt.integrity, 'sha512-' + createHash('sha512').update(bytes).digest('base64'));
  return receipt.filename;
}

function prepare(version, codec, file) {
  const cwd = join(root, 'lock-' + version);
  writePackage(cwd, { name: 'ck-consumer', version: '1.0.0', dependencies: { 'ck-contract': 'file:../' + file } });
  npm(cwd, 'install', '--package-lock-only');
  const lock = json(cwd, 'package-lock.json');
  assert.equal(lock.packages['node_modules/ck-contract'].version, version);
  assert.equal(lock.packages['node_modules/ck-contract/node_modules/ck-codec'].version, codec);
  return cwd;
}

function restore(from, label) {
  const cwd = join(root, label);
  const bytes = readFileSync(join(from, 'package-lock.json'));
  writePackage(cwd, json(from, 'package.json'));
  writeFileSync(join(cwd, 'package-lock.json'), bytes);
  npm(cwd, 'ci');
  assert.deepEqual(readFileSync(join(cwd, 'package-lock.json')), bytes);
  const require = createRequire(join(cwd, 'package.json'));
  const contract = require('ck-contract');
  const codec = createRequire(require.resolve('ck-contract'))('ck-codec/package.json');
  const contents = ['ck-contract', 'ck-codec'].map(name => {
    const path = createRequire(require.resolve('ck-contract')).resolve(name);
    return createHash('sha256').update(readFileSync(path)).digest('hex');
  });
  return {
    contents, codec: codec.version, response: contract.read(), event: contract.event(), columns: contract.columns,
    patch: ['{}', '{"note":null}', '{"note":"new"}'].map(contract.patch)
  };
}

function violations(result) {
  const failures = [];
  if (result.response.id !== 1) failures.push('api');
  if (result.event.type !== 'changed' || result.event.id !== 1) failures.push('event');
  if (!result.columns.includes('id')) failures.push('schema');
  return failures;
}

test('offline consumer with bundled transitive locks, clean restore and downgrade', async t => {
  const packages = cases.map(pack);
  const [initial, minor, major] = cases.map((row, i) => prepare(row[0], row[1], packages[i]));
  const stable = restore(initial, 'baseline');
  const next = restore(minor, 'upgrade');
  await t.test('additive API, event and column with a transitive upgrade', () => {
    assert.deepEqual(violations(stable), []);
    assert.deepEqual(violations(next), []);
    assert.equal(next.response.note, 'text');
    assert.equal(stable.codec, '1.0.0');
    assert.equal(next.codec, '1.1.0');
  });
  await t.test('omitted, null and populated patch values survive decoding', () => {
    assert.deepEqual(next.patch, ['retain', 'clear', 'new']);
  });
  await t.test('fresh restore reproduces installed code and outputs', () => {
    assert.deepEqual(restore(minor, 'replay'), next);
  });
  await t.test('consumer detects breaking API, event and schema independently', () => {
    assert.deepEqual(violations(restore(major, 'incompatible')), ['api', 'event', 'schema']);
  });
  await t.test('returning to the previous lock restores the original consumer', () => {
    assert.deepEqual(restore(initial, 'rollback'), stable);
  });
  await t.test('fresh restore refuses a substituted local tarball', () => {
    writeFileSync(join(root, packages[1]), readFileSync(join(root, packages[2])));
    assert.throws(() => restore(minor, 'substitution'), error =>
      error.status !== 0 && error.stderr?.includes('EINTEGRITY'));
  });
});
