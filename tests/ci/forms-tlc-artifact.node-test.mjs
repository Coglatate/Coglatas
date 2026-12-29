import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

for (const [name, script, ...mode] of [
  ['Nightly tallies', 'qualify-forms-multiple-choice-tlc.mjs'],
  ['Nightly reception', 'qualify-forms-reception-tlc.mjs'],
  ['Weekly reception', 'qualify-forms-reception-tlc.mjs', '--extended'],
]) {
  const verifier = fileURLToPath(new URL(`../../scripts/ci/${script}`, import.meta.url));

  test(`${name} rejects a modified jar before starting the model`, context => {
    const directory = mkdtempSync(join(tmpdir(), 'forms-tlc-artifact-'));
    context.after(() => rmSync(directory, { recursive: true }));
    const jar = join(directory, 'tla2tools.jar');
    writeFileSync(jar, 'modified TLC artifact');

    const result = spawnSync(process.execPath, [verifier, jar, process.execPath, ...mode], { encoding: 'utf8' });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /TLC jar SHA-256 mismatch/);
    assert.match(result.stderr, /Expected b6cd3c359d6b9f5ee8af6699fb8e0e87606cbbff644954fbe79fd8f4b68da6f7/);
    assert.match(result.stderr, /observed 1dccd8516ea3e9bd666241ce3883d5861fb74d050fa4a77192d7ac6a80e4b154 for 21 bytes/);
    assert.match(result.stderr, /Model execution did not start/);
  });

  test(`${name} rejects a missing jar before starting the model`, context => {
    const directory = mkdtempSync(join(tmpdir(), 'forms-tlc-artifact-'));
    context.after(() => rmSync(directory, { recursive: true }));
    const jar = join(directory, 'tla2tools.jar');

    const result = spawnSync(process.execPath, [verifier, jar, process.execPath, ...mode], { encoding: 'utf8' });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /Could not read the qualified TLC jar \(ENOENT\)/);
    assert.match(result.stderr, /Model execution did not start/);
  });
}
