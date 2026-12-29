import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { stageFormsTlcCache, verifyFormsTlcJar } from '../../scripts/ci/verify-forms-tlc-jar.mjs';

const [jar] = process.argv.slice(2);
if (!jar) throw new Error('A real qualified TLC jar is required for cache qualification.');

function cache(context) {
  const root = mkdtempSync(join(tmpdir(), 'forms-tlc-cache-'));
  context.after(() => rmSync(root, { recursive: true }));
  const directory = join(root, 'qualified');
  stageFormsTlcCache(jar, directory);
  return directory;
}

test('staging preserves the raw JAR and generates identical cache files without overwriting', context => {
  const first = cache(context);
  const second = cache(context);
  assert.equal(verifyFormsTlcJar(first), join(first, 'tla2tools.jar'));
  assert.ok(readFileSync(verifyFormsTlcJar(second)).equals(readFileSync(jar)));
  assert.ok(readFileSync(join(first, 'manifest.json')).equals(readFileSync(join(second, 'manifest.json'))));
  assert.throws(() => stageFormsTlcCache(jar, first), { code: 'EEXIST' });
});

test('cache pins the reviewed artifact identity independently of manifest content', context => {
  const directory = cache(context);
  const file = join(directory, 'manifest.json');
  const original = readFileSync(file, 'utf8');
  assert.equal(original, JSON.stringify({
    schemaVersion: 1,
    file: 'tla2tools.jar',
    sourceRevision: '7c00e6c4f31e587b17fdd8a9a619ddd150d2bd6e',
    digestAlgorithm: 'sha256',
    contentDigest: 'b6cd3c359d6b9f5ee8af6699fb8e0e87606cbbff644954fbe79fd8f4b68da6f7',
  }) + '\n');
  for (const invalid of [
    original.replace('sha256', 'sha512'),
    original.replace('7c00e6c', '0000000'),
    original.replace('b6cd3c35', '660e7b33'),
    original.replace('{', '{"digestAlgorithm":"sha512",'),
    original + original,
    original.replace('\n', '\r\n'),
  ]) {
    writeFileSync(file, invalid);
    assert.throws(() => verifyFormsTlcJar(directory), /TLC cache manifest does not match/);
  }
  unlinkSync(file);
  assert.throws(() => verifyFormsTlcJar(directory), /Expected only the TLC manifest and jar/);
});

test('cache rejects unexpected files, changed bytes and missing artifacts', context => {
  const directory = cache(context);
  const file = join(directory, 'tla2tools.jar');
  const extra = join(directory, 'CommunityModules.jar');
  writeFileSync(extra, 'unexpected classpath addition');
  assert.throws(() => verifyFormsTlcJar(directory), /Expected only the TLC manifest and jar/);
  unlinkSync(extra);
  const changed = readFileSync(file);
  changed[0] ^= 1;
  writeFileSync(file, changed);
  assert.throws(() => verifyFormsTlcJar(directory), /TLC jar SHA-256 mismatch/);
  assert.throws(() => stageFormsTlcCache(file, join(directory, 'copy')), /TLC jar SHA-256 mismatch/);
  unlinkSync(file);
  assert.throws(() => verifyFormsTlcJar(directory), /Expected only the TLC manifest and jar/);
});
