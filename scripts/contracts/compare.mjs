// Matched TypeScript micro-edits on a deliberately small consumer surface.
import { writeFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';

const [dir, compiler] = process.argv.slice(2);
const results = JSON.parse(readFileSync(join(dir, 'results.json')));
const baseline = {
  native: `export interface Request {
  goal?: string | null
}
export interface Response {
}
export interface ErrorBody {
}
export interface Query {
  pageSize?: number | string
}
export type Status = 200 | 409
`,
  generated: `import type { components, operations } from './wire'
export type Request = components['schemas']['TaskUpdateDetailsRequest']
export type Response = components['schemas']['CanonicalTaskResponse']
export type ErrorBody = components['schemas']['ApiErrorBody']
export type Query = NonNullable<operations['V1TasksByIdActivityGet']['parameters']['query']>
export type Status = keyof operations['V1TasksByIdPatch']['responses']
`,
};
const policy = `export const valid = (progress: number) => progress >= 0
export const clearAllowed = true
export const transport = 'first'
`;
const checks = {
  response: 'type Field = Response["example"]',
  request: 'type Field = Request["example"]',
  'required-request': 'type RequiredField = Assert<{} extends Pick<Request,"example"> ? false : true>',
  nullability: 'type Field = Assert<null extends Request["goal"] ? false : true>',
  error: 'const unavailable: Status = 503',
  pagination: 'type RequiredPage = Assert<{} extends Pick<Query,"pageSize"> ? false : true>',
  shared: 'type Field = ErrorBody["example"]',
  endpoint: 'type Added = NewEndpoint',
};
const files = [];
const measures = {};
for (const scenario of Object.keys(results)) {
  const row = (measures[scenario] = {});
  for (const [kind, source] of Object.entries(baseline)) {
    let after = source;
    if (kind === 'native') {
      const member = { request: 'Request', response: 'Response', shared: 'ErrorBody' }[scenario];
      if (member) after = source.replace(member + ' {', member + ' {\n  example?: string');
      if (scenario === 'required-request') after = source.replace('Request {', 'Request {\n  example: string');
      if (scenario === 'nullability') after = source.replace('string | null', 'string');
      if (scenario === 'pagination') after = source.replace('pageSize?', 'pageSize');
      if (scenario === 'error') after = source.replace('200 | 409', '200 | 409 | 503');
      if (scenario === 'endpoint')
        after += 'export type NewEndpoint = { method: "GET", path: "/example", status: 204 }\n';
    } else {
      if (scenario === 'rename') after = source.replace('V1TasksByIdPatch', 'UpdatedTask');
      if (scenario === 'endpoint') after += 'export type NewEndpoint = operations["Example"]\n';
    }
    let adapter = policy;
    if (scenario === 'validation') adapter = policy.replace('>= 0', '>= 0 && progress <= 100');
    if (scenario === 'mutation') adapter = policy.replace('= true', '= false');
    if (scenario === 'adapter') adapter = policy.replace('first', 'second');
    const write = (suffix, data) => {
      const file = resolve(dir, kind + '-' + scenario + suffix + '.ts');
      writeFileSync(file, data);
      return file;
    };
    const before = write('-before', source + policy);
    const candidate = write('-after', after + adapter);
    let lines = 0;
    try {
      execFileSync('git', ['diff', '--no-index', '--numstat', before, candidate], { stdio: 'pipe' });
    } catch (e) {
      assert.equal(e.status, 1);
      const [a, b] = e.stdout.toString().split('\t');
      lines = Number(a) + Number(b);
    }
    row[kind] = lines;
    const check = checks[scenario] ?? '';
    files.push(
      write(
        '-check',
        after.replace('./wire', './' + scenario) +
          adapter +
          'type Assert<T extends true> = T\n' +
          check +
          '\n',
      ),
    );
  }
}
const start = performance.now();
execFileSync(
  process.execPath,
  [compiler, '--strict', '--noEmit', '--target', 'es2022', '--skipLibCheck', ...files],
  { stdio: 'inherit' },
);
console.log(JSON.stringify({ measures, compileMs: Math.round(performance.now() - start) }));
