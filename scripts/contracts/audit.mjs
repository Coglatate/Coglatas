import fs from 'node:fs';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
const [file, out] = process.argv.slice(2);
const raw = fs.readFileSync(file),
  doc = JSON.parse(raw),
  schemas = doc.components.schemas;
fs.mkdirSync(out, { recursive: true });
const entries = Object.entries,
  keys = Object.keys;
const write = (name, x) =>
  fs.writeFileSync(out + '/' + name, typeof x === 'string' ? x : JSON.stringify(x, null, 2) + '\n');
const refs = (x) => [...JSON.stringify(x).matchAll(/"#\/components\/schemas\/([^"]+)"/g)].map((m) => m[1]);
function closure(x) {
  const set = new Set(refs(x));
  for (const k of set) {
    assert.ok(Object.hasOwn(schemas, k), k);
    refs(schemas[k]).forEach((n) => set.add(n));
  }
  return [...set].sort();
}
const rows = [],
  usage = { request: new Set(), response: new Set() };
for (const [path, item] of entries(doc.paths))
  for (const [verb, op] of entries(item)) {
    if (!/^(get|post|delete|put|patch|options|head|trace)$/.test(verb)) continue;
    const method = verb.toUpperCase(),
      key = method + ' ' + path;
    const parameters = [...(item.parameters ?? []), ...(op.parameters ?? [])],
      request = op.requestBody ?? null;
    const responses = op.responses,
      security = op.security ?? doc.security ?? null;
    const findings = [];
    function gap(category, evidence, severity = 'review') {
      findings.push({ category, evidence, severity });
    }
    const operationId = op.operationId ?? null;
    if (!operationId) gap('missing-id', 'operationId absent');
    const names = parameters.map((p) => p.name);
    const paths = parameters
      .filter((p) => p.in === 'path' && p.required)
      .map((p) => p.name)
      .sort();
    if (JSON.stringify(paths) !== JSON.stringify([...path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]).sort()))
      gap('path', 'template vs required parameters', 'high');
    if (!security?.length) gap('auth-review', 'no explicit or inherited security');
    const success = keys(responses).filter((s) => s.startsWith('2'));
    const errors = keys(responses).filter((s) => /^[45]|^default/.test(s));
    if (!success.length) gap('success-status', 'no 2xx', 'high');
    if (!errors.length) gap('error-status', 'no 4xx/5xx/default');
    const missing = [];
    const verifiedBodyless = [];
    for (const status of [...success, ...errors]) {
      const r = responses[status],
        media = entries(r.content ?? {});
      if (method === 'HEAD' || ['204', '205', '304'].includes(status)) continue;
      if (status === '414' && r['x-coglatas-bodyless'] === true && !r.$ref && !media.length) {
        verifiedBodyless.push(status);
        continue;
      }
      if (
        media.length &&
        media.every(([m, v]) => v.schema || /octet-stream|event-stream|^image\/|^video\/|^audio\//.test(m))
      )
        continue;
      if (success.includes(status)) {
        const kind = /download|export|stream|file|attachment/i.test(path)
          ? 'possible-stream'
          : /DELETE|POST|PUT|PATCH/.test(method)
            ? 'possible-empty'
            : 'read-review';
        missing.push({ status, kind });
        gap('success-schema', status + ' ' + kind);
      } else gap('error-body-review', status + ' schema absent; may be empty');
    }
    if (request && !Object.values(request.content ?? {}).some((m) => m.schema))
      gap('request-schema', 'requestBody.content');
    if (key === 'PATCH /api/tasks/{taskItemId}') {
      if (!schemas.TaskUpdateDetailsRequest?.properties?.expectedVersion?.minimum)
        gap(
          'request-validation',
          'TaskCommandService.UpdateDetailsAsync lines 43-55 vs TaskUpdateDetailsRequest required/ranges',
          'high',
        );
      if (!responses[409])
        gap('missing-conflict', 'ProjectsController.ToTaskActionResult + prior PostgreSQL race', 'high');
      if (!responses[200]?.content)
        gap('confirmed-json', 'ProjectsController.ToTaskActionResult returns CanonicalTaskResponse', 'high');
    }
    if (/^GET \/api\/workspaces(\/archived)?$/.test(key) && !responses[200]?.content)
      gap('confirmed-json', 'WorkspacesController.List/ListArchived Ok + IWorkspaceService', 'high');
    const inputs = closure([parameters, request]),
      outputs = closure(responses);
    inputs.forEach((x) => usage.request.add(x));
    outputs.forEach((x) => usage.response.add(x));
    const fields = names.concat(inputs.flatMap((n) => keys(schemas[n].properties ?? {})));
    rows.push({
      key,
      method,
      path,
      operationId,
      domain: op.tags?.[0] ?? 'untagged',
      parameters,
      request,
      deprecated: !!op.deprecated,
      requestMedia: keys(request?.content ?? {}),
      responses: Object.fromEntries(
        entries(responses).map(([s, r]) => [
          s,
          {
            media: Object.fromEntries(entries(r.content ?? {}).map(([m, v]) => [m, v.schema ?? null])),
            headers: r.headers,
          },
        ]),
      ),
      security,
      success,
      errors,
      missing,
      inputs,
      outputs,
      pagination: names.filter((n) => /page|limit|cursor|offset|take|skip/i.test(n)),
      concurrency: fields.filter((n) => /version|etag|if-match/i.test(n)),
      idempotency: names.filter((n) => /idempot/i.test(n)),
      multipart: keys(request?.content ?? {}).filter((m) => m.startsWith('multipart')),
      streamingHint: /octet-stream|event-stream|binary/.test(JSON.stringify(responses)),
      cancellation: 'unverified',
      runtime: 'unverified as a whole',
      verifiedBodyless,
      findings,
    });
  }
const idCounts = new Map();
for (const { operationId } of rows) {
  if (!operationId) continue;
  const key = operationId.trim().toLowerCase();
  idCounts.set(key, (idCounts.get(key) ?? 0) + 1);
}
for (const r of rows) {
  if (r.operationId && idCounts.get(r.operationId.trim().toLowerCase()) > 1)
    r.findings.push({ category: 'duplicate-id', severity: 'high', evidence: r.operationId });
  r.contractStatus = r.findings.some((f) => !['error-body-review', 'auth-review'].includes(f.category))
    ? 'incomplete'
    : 'unverified';
}
const inventory = entries(schemas).map(([name, schema]) => {
  const properties = schema.properties ?? {},
    required = schema.required ?? [];
  const findings = [];
  if (name === 'TaskUpdateDetailsRequest' && !properties.expectedVersion?.minimum)
    findings.push({
      category: 'validator-gap',
      severity: 'high',
      evidence: 'TaskCommandService.cs:43 rejects nonpositive expectedVersion; no minimum',
    });
  if (name === 'TaskUpdateDetailsRequest') {
    for (const field of ['title', 'priority', 'progressPercent', 'expectedVersion'])
      if (!required.includes(field))
        findings.push({
          category: 'missing-required',
          field,
          severity: 'high',
          evidence:
            'TaskCommandService.cs:43-55 checks positive version, trimmed nonempty title, defined priority and progress',
        });
    for (const [field, max] of [
      ['title', 240],
      ['description', 8000],
      ['progressPercent', 100],
    ])
      if (!(properties[field].maxLength ?? properties[field].maximum))
        findings.push({
          category: 'range-review',
          field,
          max,
          severity: 'review',
          evidence: 'TaskCommandService.cs:47-53; lengths apply after trimming',
        });
  }
  return {
    name,
    request: usage.request.has(name),
    response: usage.response.has(name),
    recursive: closure(schema).includes(name),
    optional: keys(properties).filter((k) => !required.includes(k)),
    explicitNullable: entries(properties)
      .filter(
        ([, p]) =>
          p.type?.includes('null') ||
          p.nullable ||
          p.oneOf?.some((x) => x.type === 'null') ||
          schemas[p.$ref?.split('/').pop()]?.type?.includes('null'),
      )
      .map(([k]) => k),
    features: keys(properties)
      .map((field) => ({
        field,
        ...Object.fromEntries(
          entries(properties[field]).filter(([k]) =>
            [
              'format',
              'enum',
              'oneOf',
              'anyOf',
              'allOf',
              'pattern',
              'minimum',
              'maximum',
              'minLength',
              'maxLength',
            ].includes(k),
          ),
        ),
      }))
      .filter((x) => keys(x).length > 1),
    validation: 'unverified beyond findings',
    findings,
    schema,
  };
});
function counts(rs) {
  const n = (fn) => rs.filter(fn).length,
    has = (c) => n((r) => r.findings.some((f) => f.category === c));
  return {
    total: rs.length,
    complete: 0,
    incomplete: n((r) => r.contractStatus === 'incomplete'),
    unverified: n((r) => r.contractStatus === 'unverified'),
    missingId: has('missing-id'),
    duplicateId: has('duplicate-id'),
    missingSuccess: has('success-schema'),
    verifiedBodylessResponses: rs.reduce((count, row) => count + row.verifiedBodyless.length, 0),
    successReviewByHint: Object.fromEntries(
      ['read-review', 'possible-empty', 'possible-stream'].map((hint) => [
        hint,
        {
          operations: n((r) => r.missing.some((item) => item.kind === hint)),
          responses: rs.flatMap((r) => r.missing).filter((item) => item.kind === hint).length,
        },
      ]),
    ),
    confirmedJson: has('confirmed-json'),
    noErrors: has('error-status'),
    errorSchemaReview: has('error-body-review'),
    authReview: has('auth-review'),
    securityReview: n(
      (r) =>
        !r.security?.length ||
        [401, 403, 404].some((s) => r.responses[s] && !keys(r.responses[s].media).length),
    ),
    strictGeneratorBlocked: n(
      (r) => !r.operationId || r.missing.length || r.findings.some((f) => f.severity === 'high'),
    ),
  };
}
const summary = {
  sha256: crypto.createHash('sha256').update(raw).digest('hex'),
  paths: keys(doc.paths).length,
  schemas: inventory.length,
  schemaGaps: inventory.filter((x) => x.findings.length).length,
  ...counts(rows),
};
console.log(summary);
write('summary.json', summary);
write(
  'domains.json',
  Object.fromEntries(
    entries(
      rows.reduce((groups, r) => {
        (groups[r.domain] ??= []).push(r);
        return groups;
      }, Object.create(null)),
    ).map(([k, v]) => [k, counts(v)]),
  ),
);
for (const [name, list] of [
  ['operations', rows],
  ['schemas', inventory],
])
  write(name + '.ndjson', list.map((x) => JSON.stringify(x)).join('\n') + '\n');

const debt = rows
  .flatMap((r) => r.findings.map((f) => [r.key, f.category, f.evidence]))
  .concat(inventory.flatMap((s) => s.findings.map((f) => [s.name, f.category, f.field ?? f.evidence])))
  .map((row) => row.join(' | '))
  .sort();
const ledger = Object.fromEntries(
  rows.map((r) => [
    r.key,
    [
      r.operationId,
      ...r.findings.map((f) => f.category + (/^\d{3}/.test(f.evidence) ? '-' + f.evidence.slice(0, 3) : '')),
    ],
  ]),
);
for (const item of inventory.filter((x) => x.findings.length))
  ledger['schema ' + item.name] = [null, ...item.findings.map((f) => f.category + '-' + (f.field ?? ''))];
write(
  'ledger.json',
  '{\n' +
    entries(ledger)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => '  ' + JSON.stringify(k) + ': ' + JSON.stringify(v))
      .join(',\n') +
    '\n}\n',
);
write('debt.json', debt);
if (process.argv[4]) {
  const previous = JSON.parse(fs.readFileSync(process.argv[4], 'utf8'));
  const added = [];
  for (const [key, [id, ...flags]] of entries(ledger)) {
    const [old, ...known] = previous[key] ?? [];
    if (old && old !== id) added.push([key, 'renamed', old, id]);
    for (const flag of flags) if (!known.includes(flag)) added.push([key, flag]);
  }
  for (const key of keys(previous))
    if (!key.startsWith('schema ') && !ledger[key]) added.push([key, 'removed']);
  write('added.json', added);
  if (added.length) {
    console.error('New review items:', added.length, added.slice(0, 10));
    process.exitCode = 1;
  }
}
