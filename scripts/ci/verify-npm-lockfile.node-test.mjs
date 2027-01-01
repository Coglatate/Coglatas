import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const policy = fileURLToPath(new URL('./verify-npm-lockfile.mjs', import.meta.url));

function runPolicy(context, allowScripts, versions) {
  const root = mkdtempSync(join(tmpdir(), 'npm-lockfile-policy-'));
  const manifest = join(root, 'package.json');
  const lockfile = join(root, 'package-lock.json');
  context.after(() => {
    unlinkSync(lockfile);
    unlinkSync(manifest);
    rmdirSync(root);
  });
  writeFileSync(manifest, JSON.stringify({ name: 'install-policy-fixture', allowScripts }));
  const packages = { '': { name: 'install-policy-fixture' } };
  versions.forEach((version, index) => {
    const parent = index === 0 ? '' : `node_modules/parent-${index}/`;
    packages[`${parent}node_modules/example`] = { version, hasInstallScript: true };
  });
  writeFileSync(lockfile, JSON.stringify({ lockfileVersion: 3, packages }));
  const result = spawnSync(process.execPath, [policy, root], { encoding: 'utf8' });
  assert.ifError(result.error);
  return result;
}

test('retains a package-wide denial when an exact approval wins for the only version', (context) => {
  const result = runPolicy(context, { example: false, 'example@1.0.0': true }, ['1.0.0']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /approvedInstallScripts=1 deniedInstallScripts=0/u);
});

test('an unreviewed version of a retained package is denied by the package-wide rule', (context) => {
  const result = runPolicy(context, { example: false, 'example@1.0.0': true }, ['1.0.0', '2.0.0']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /approvedInstallScripts=1 deniedInstallScripts=1/u);
});

test('rejects a stale package-wide denial when no scripted package version remains', (context) => {
  const result = runPolicy(context, { example: false }, []);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /stale allowScripts entry example\b/u);
});

test('rejects a stale positive approval even with a live package-wide denial', (context) => {
  const result = runPolicy(context, { example: false, 'example@1.0.0': true }, ['2.0.0']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /stale allowScripts entry example@1\.0\.0\b/u);
});
