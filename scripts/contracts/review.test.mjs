import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ref = (name) => ({ $ref: '#/components/schemas/' + name });
const doc = {
  paths: {
    '/a': { parameters: [{ schema: ref('A') }], get: { operationId: 'One', tags: ['Group'], responses: {} } },
    '/b': { get: { operationId: 'Two', responses: { 200: { schema: ref('B') } } } },
  },
  components: { schemas: { A: { items: ref('B') }, B: { items: ref('A') }, Unused: {} } },
};
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'contract-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  function save(value, name = 'base') {
    const file = join(dir, name);
    writeFileSync(file, JSON.stringify(value));
    return file;
  }
  const run = (command, ...args) =>
    spawnSync(
      process.execPath,
      [fileURLToPath(new URL('review.mjs', import.meta.url)), command, join(dir, 'base'), ...args],
      { encoding: 'utf8' },
    );
  save(doc);
  return { save, run };
}
test('path parameters, recursive refs and selectors yield the same minimal closure', (t) => {
  const { run } = fixture(t);
  for (const args of [
    ['id', 'One'],
    ['domain', 'Group'],
    ['route', 'GET /a'],
    ['resource', 'a'],
    ['schema', 'A'],
  ]) {
    const { stdout } = run('extract', ...args);
    assert.deepEqual(Object.keys(JSON.parse(stdout).contract.components.schemas), ['A', 'B']);
  }
});
test('missing references and case insensitive collisions fail', (t) => {
  const { save, run } = fixture(t);
  assert.equal(run('check').status, 0);
  const copy = structuredClone(doc);
  copy.paths['/b'].get.operationId = 'one';
  save(copy);
  assert.match(run('check').stderr, /duplicate/);
  delete copy.components.schemas.B;
  save(copy);
  assert.notEqual(run('extract', 'id', 'One').status, 0);
});
test('shared validation changes affect both operations, rename affects source', (t) => {
  const { save, run } = fixture(t);
  const copy = structuredClone(doc);
  copy.components.schemas.A.required = ['id'];
  copy.paths['/a'].get.operationId = 'Three';
  const report = JSON.parse(run('diff', save(copy, 'next')).stdout);
  assert.deepEqual(report.affected, ['GET /a', 'GET /b']);
  assert.deepEqual(
    report.delta.map((x) => x.risk),
    ['potential-breaking', 'source-review'],
  );
});
