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

test('extraction rejects invalid paths and only resolves own component properties', (t) => {
  const { save, run } = fixture(t);
  const copy = structuredClone(doc);
  copy.paths = { ...copy.paths, ['__proto__']: copy.paths['/a'] };
  save(copy);
  assert.match(run('extract', 'id', 'One').stderr, /Invalid OpenAPI path/);

  delete copy.paths.__proto__;
  copy.paths['x-vendor'] = null;
  copy.paths['/a'].parameters = [{ schema: ref('__proto__') }];
  save(copy);
  assert.match(run('extract', 'id', 'One').stderr, /Unresolved OpenAPI reference/);

  copy.components.schemas = { ['__proto__']: { type: 'string' } };
  save(copy);
  const result = run('extract', 'id', 'One', '--spec');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(Object.keys(JSON.parse(result.stdout).components.schemas), ['__proto__']);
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

test('extraction retains referenced headers, parameters, request and response components and effective security', (t) => {
  const { save, run } = fixture(t);
  const copy = structuredClone(doc);
  copy.security = [{ cookie: [] }];
  copy.paths['/a'].get.requestBody = { $ref: '#/components/requestBodies/Upload' };
  copy.paths['/a'].get.responses = { 200: { $ref: '#/components/responses/Download' } };
  copy.paths['/b'].get.security = [];
  copy.paths['/a'].parameters.push({ $ref: '#/components/parameters/Page' });
  Object.assign(copy.components, {
    securitySchemes: { cookie: { type: 'apiKey', in: 'cookie', name: 'session' }, unused: { type: 'http', scheme: 'bearer' } },
    requestBodies: { Upload: { content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } } } },
    responses: { Download: { headers: { ETag: { $ref: '#/components/headers/Version' } } } },
    headers: { Version: { schema: { $ref: '#/components/schemas/A/properties/version' } } },
    parameters: { Page: { name: 'page', in: 'query', schema: { type: 'integer' } } },
  });
  copy.components.schemas.A.properties = { version: { anyOf: [{ type: 'null' }, ref('B')] } };
  copy.components.schemas.B.discriminator = { propertyName: 'kind', mapping: { nested: 'Nested' } };
  copy.components.schemas.Nested = { allOf: [{ type: 'object', additionalProperties: ref('B') }] };
  save(copy);
  const first = run('extract', 'id', 'One', '--spec');
  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.stdout, run('extract', 'route', 'GET /a', '--spec').stdout);
  const { components } = JSON.parse(first.stdout);
  assert.deepEqual(Object.keys(components), ['headers', 'parameters', 'requestBodies', 'responses', 'schemas', 'securitySchemes']);
  assert.deepEqual(Object.keys(components.schemas), ['A', 'B', 'Nested']);
  assert.deepEqual(Object.keys(components.securitySchemes), ['cookie']);
  copy.components.securitySchemes.cookie.name = 'changed';
  assert.deepEqual(JSON.parse(run('diff', save(copy, 'next')).stdout).affected, ['GET /a']);
  copy.components.headers.Version.schema.$ref += '/missing';
  save(copy);
  assert.match(run('extract', 'id', 'One').stderr, /Unresolved OpenAPI reference/);
  copy.components.headers.Version.schema.$ref = 'external.json#/Version';
  save(copy);
  assert.match(run('extract', 'id', 'One').stderr, /Unsupported OpenAPI reference/);
});

test('structural mutations flag removed response fields, required parameters and response changes', (t) => {
  const { save, run } = fixture(t);
  const base = structuredClone(doc);
  base.components.schemas.A.properties = { version: { type: 'string' } };
  base.paths['/a'].parameters[0].required = false;
  base.paths['/a'].get.responses = { 200: { content: { 'application/json': { schema: ref('A') } } } };
  save(base);
  const next = structuredClone(base);
  delete next.components.schemas.A.properties.version;
  next.paths['/a'].parameters[0].required = true;
  next.paths['/a'].get.responses = { 202: { content: { 'text/plain': { schema: { type: 'string' } } } } };
  delete next.paths['/b'];
  next.paths['/c'] = base.paths['/b'];
  const report = JSON.parse(run('diff', save(next, 'next')).stdout);
  assert.deepEqual(report.affected, ['GET /a', 'GET /b', 'GET /c']);
  for (const key of ['version', '200', '/b'])
    assert.equal(report.delta.find(({ path }) => path.at(-1) === key).risk, 'potential-breaking');
});
