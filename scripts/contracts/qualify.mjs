// Offline experiment. Supply an isolated, previously reviewed tool installation.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { resolve, join } from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const [input, dir, tsCli, nswag] = process.argv.slice(2);
assert(input && dir && tsCli && nswag, 'Expected input, output directory, TypeScript CLI and NSwag path or --typescript-only');
const languages = nswag === '--typescript-only' ? ['ts'] : ['ts', 'cs'];
fs.mkdirSync(dir, { recursive: false });
const review = fileURLToPath(new URL('review.mjs', import.meta.url));
const routes = [
  'GET /api/workspaces',
  'GET /api/workspaces/archived',
  'GET /api/tasks/{taskItemId}',
  'PATCH /api/tasks/{taskItemId}',
  'GET /api/tasks/{taskItemId}/activity',
  'GET /api/v1/public/surveys/{code}',
  'POST /api/v1/public/surveys/{code}/submissions',
  'GET /api/workspaces/{workspaceId}/members',
  'POST /api/workspaces/{workspaceId}/members',
  'PATCH /api/workspaces/{workspaceId}/members/{userId}',
  'GET /api/v1/core/forms',
  'GET /api/v1/public/events/{code}/presentations',
];
const run = (...args) =>
  execFileSync(process.execPath, [review, ...args], { encoding: 'utf8', maxBuffer: 10000000 });
const base = JSON.parse(run('extract', input, 'list', ...routes, '--spec'));
const save = (name, data) => {
  const file = resolve(dir, name + '.json');
  fs.writeFileSync(file, JSON.stringify(data));
  return file;
};
const origin = save('base', base);
const cases = {
  repeat: () => {},
  response: (_, s) => {
    s.CanonicalTaskResponse.properties.example = { type: 'string' };
  },
  request: (_, s) => {
    s.TaskUpdateDetailsRequest.properties.example = { type: 'string' };
  },
  nullability: (_, s) => {
    s.OptionalString.type = 'string';
  },
  validation: (_, s) => {
    s.TaskUpdateDetailsRequest.properties.progressPercent.maximum = 100;
  },
  error: (op) => {
    op.responses[503] = { description: 'Unavailable' };
  },
  rename: (op) => {
    op.operationId = 'UpdatedTask';
  },
  endpoint: (_, s, p) => {
    p['/example'] = { get: { operationId: 'Example', responses: { 204: { description: 'Empty' } } } };
  },
  pagination: (_, s, p) => {
    p['/api/tasks/{taskItemId}/activity'].get.parameters.find((x) => x.name === 'pageSize').required = true;
  },
  mutation: (op) => {
    op['x-mutation'] = 'reject-null';
  },
  adapter: () => {},
  handler: () => {},
  shared: (_, s) => {
    s.ApiErrorBody.properties.example = { type: 'string' };
  },
  'required-request': (_, s) => {
    const request = s.TaskUpdateDetailsRequest;
    request.properties.example = { type: 'string' };
    request.required = [...(request.required ?? []), 'example'];
  },
};
const results = {};
for (const [name, change] of Object.entries({ base: () => {}, ...cases })) {
  const d = structuredClone(base);
  change(d.paths['/api/tasks/{taskItemId}'].patch, d.components.schemas, d.paths);
  const file = save(name, d);
  const report = JSON.parse(run('diff', origin, file));
  const row = (results[name] = { affected: report.affected.length, bytes: fs.statSync(file).size });
  for (const ext of languages) {
    const out = resolve(dir, name + '.' + ext);
    const start = performance.now();
    if (ext === 'ts') execFileSync(process.execPath, [tsCli, file, '-o', out]);
    else
      execFileSync(nswag, [
        'openapi2csclient',
        '/input:' + file,
        '/output:' + out,
        '/Namespace:Qualification',
        '/JsonLibrary:SystemTextJson',
        '/GenerateNullableReferenceTypes:true',
        '/GenerateClientClasses:false',
        '/GenerateDefaultValues:false',
      ]);
    const ms = Math.round(performance.now() - start);
    const lines = fs.readFileSync(out, 'utf8').split('\n').length;
    const original = join(dir, 'base.' + ext);
    let churn = 0;
    if (!fs.readFileSync(original).equals(fs.readFileSync(out))) {
      try {
        execFileSync('git', ['diff', '--no-index', '--numstat', original, out], { stdio: 'pipe' });
      } catch (e) {
        assert.equal(e.status, 1);
        const [a, b] = e.stdout.toString().split('\t');
        churn = Number(a) + Number(b);
      }
    }
    if (name === 'repeat')
      assert(fs.readFileSync(original).equals(fs.readFileSync(out)), 'Repeat differed: ' + ext);
    row[ext] = { ms, lines, churn };
  }
  save('results', results);
  console.log(name, row.affected, ...languages.map((language) => row[language].churn));
}
