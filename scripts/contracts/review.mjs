import fs from 'node:fs';
import assert from 'node:assert/strict';

const [command, file, ...args] = process.argv.slice(2);
const load = (path) => JSON.parse(fs.readFileSync(path, 'utf8'));
const doc = load(file);
const sorted = (entries) => Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
const json = (value, indent) =>
  JSON.stringify(
    value,
    (_, x) => (x && typeof x === 'object' && !Array.isArray(x) ? sorted(Object.entries(x)) : x),
    indent,
  );

const cache = new WeakMap();
function operations(d) {
  if (cache.has(d)) return cache.get(d);
  const paths = Object.entries(d.paths).filter(([path]) => !path.startsWith('x-'));
  for (const [path, item] of paths) {
    assert(path.startsWith('/'), 'Invalid OpenAPI path: ' + path);
    assert(!item.$ref, 'Referenced top-level path items are unsupported: ' + path + ' ' + item.$ref);
  }
  const ops = sorted(
    paths.flatMap(([path, item]) =>
      Object.entries(item)
        .filter(([v]) => /^(get|put|post|delete|options|head|patch|trace)$/.test(v))
        .map(([v, op]) => [v.toUpperCase() + ' ' + path, { path, v, op }]),
    ),
  );
  cache.set(d, ops);
  return ops;
}

// Follow component cycles once. Reject unsupported refs instead of returning a partial packet.
function subset(d, keys, names = []) {
  const all = operations(d);
  const { paths, components = {}, tags, security, webhooks, ...root } = d;
  const result = { ...root, paths: Object.create(null), components: Object.create(null) };
  const queue = new Set(names.map((name) => ['schemas', name]).map(componentRef));
  function componentRef([kind, name]) {
    return '#/components/' + kind + '/' + encodeURIComponent(name.replaceAll('~', '~0').replaceAll('/', '~1'));
  }
  function requireSchemes(requirements) {
    for (const requirement of requirements ?? [])
      for (const name of Object.keys(requirement))
        queue.add(componentRef(['securitySchemes', name]));
  }
  for (const key of keys) {
    const { path, v, op } = all[key];
    if (op.security === undefined && security !== undefined) result.security = security;
    requireSchemes(op.security ?? security);
    result.paths[path] ??= Object.fromEntries(
      Object.entries(paths[path]).filter(([verb]) => !Object.hasOwn(all, verb.toUpperCase() + ' ' + path)),
    );
    result.paths[path][v] = op;
  }
  function scan(x) {
    if (!x || typeof x !== 'object') return;
    if (typeof x.$ref === 'string') queue.add(x.$ref);
    for (const ref of Object.values(x.discriminator?.mapping ?? {})) {
      assert.equal(typeof ref, 'string', 'Invalid discriminator mapping');
      queue.add(/^[\w.-]+$/.test(ref) ? componentRef(['schemas', ref]) : ref);
    }
    Object.values(x).forEach(scan);
  }
  scan(result);
  for (const ref of queue) {
    assert(ref.startsWith('#/'), 'Unsupported OpenAPI reference: ' + ref);
    const pointer = decodeURIComponent(ref.slice(1));
    const tokens = pointer.split('/').slice(1).map((token) => {
      assert(!/~(?![01])/.test(token), 'Invalid JSON Pointer: ' + ref);
      return token.replaceAll('~1', '/').replaceAll('~0', '~');
    });
    const [root, kind, name] = tokens;
    assert(root === 'components' && tokens.length >= 3, 'Unsupported OpenAPI reference: ' + ref);
    let target = d;
    for (const token of tokens) {
      assert(target && Object.hasOwn(target, token), 'Unresolved OpenAPI reference: ' + ref);
      target = target[token];
    }
    result.components[kind] ??= Object.create(null);
    if (Object.hasOwn(result.components[kind], name)) continue;
    result.components[kind][name] = components[kind][name];
    scan(components[kind][name]);
  }
  return result;
}

function changes(a, b, path = [], result = []) {
  if (json(a) === json(b)) return result;
  if ([a, b].every((x) => x && typeof x === 'object' && !Array.isArray(x))) {
    for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort())
      changes(a[k], b[k], [...path, k], result);
    return result;
  }
  const key = path.at(-1);
  const named = ['properties', 'schemas', 'headers', 'paths', 'responses'].includes(path.at(-2));
  const category = named
    ? 'wire'
    : key === 'operationId'
      ? 'generated-source'
      : ['security', 'securitySchemes'].some((k) => path.includes(k))
        ? 'authorization'
        : ['description', 'summary', 'example', 'examples', 'externalDocs'].includes(key)
          ? 'documentation'
          : [
                'required',
                'minimum',
                'maximum',
                'minLength',
                'maxLength',
                'pattern',
                'additionalProperties',
                'parameters',
              ].includes(key)
            ? 'validation'
            : ['type', 'format', 'enum', 'nullable', 'oneOf', 'anyOf'].includes(key)
              ? 'serialization'
              : ['default', 'deprecated', 'x-mutation'].includes(key)
                ? 'behavior'
                : 'wire';
  const risk =
    category === 'documentation'
      ? 'documentation'
      : category === 'generated-source'
        ? 'source-review'
        : b === undefined ||
            (category === 'serialization' && a !== undefined) ||
            category === 'authorization' ||
            (category === 'validation' && key !== 'required') ||
            (category === 'validation' && key === 'required' &&
              (b === true || (Array.isArray(b) && b.some((x) => !Array.isArray(a) || !a.includes(x)))))
          ? 'potential-breaking'
          : 'review';
  result.push({ path, category, risk, before: a, after: b });
  return result;
}

const all = operations(doc);
const keys = Object.keys(all);
const output = (x) => console.log(json(x, args.includes('--pretty') ? 2 : undefined));
if (command === 'normalize') output(doc);
else if (command === 'check') {
  const ids = new Set();
  assert(keys.length);
  for (const [key, { op }] of Object.entries(all)) {
    const id = op.operationId?.trim().toLowerCase();
    assert(id && !ids.has(id), key + ' missing or duplicate operation ID ' + id);
    ids.add(id);
  }
  subset(doc, keys);
  if (args.includes('--coglatas')) {
    const task = all['PATCH /api/tasks/{taskItemId}'].op;
    const schemas = doc.components.schemas;
    assert.equal(task.operationId, 'V1TasksByIdPatch');
    for (const field of ['title', 'priority', 'progressPercent', 'expectedVersion'])
      assert(schemas.TaskUpdateDetailsRequest.required.includes(field));
    for (const field of ['deadlineAt', 'goal', 'deliverable', 'constraints'])
      assert(!schemas.TaskUpdateDetailsRequest.required.includes(field));
    for (const [status, type] of [
      [200, 'CanonicalTaskResponse'],
      [409, 'TaskCommandErrorResponse'],
    ]) {
      assert.equal(
        task.responses[status].content['application/json'].schema.$ref,
        '#/components/schemas/' + type,
      );
    }
    for (const [route, type] of [
      ['/api/workspaces', 'WorkspaceDashboardListItemResponse'],
      ['/api/workspaces/archived', 'WorkspaceListItemResponse'],
    ]) {
      assert.equal(
        doc.paths[route].get.responses[200].content['application/json'].schema.items.$ref,
        '#/components/schemas/' + type,
      );
    }
    const role = schemas.WorkspaceDashboardListItemResponse.properties.currentUserRole.oneOf;
    assert(
      role.some((x) => x.type === 'null') &&
        role.some((x) => x.type === 'string' && x.enum.includes('Owner')),
    );
  }
  console.log(ids.size + ' unique IDs');
} else if (command === 'diff') {
  const next = load(args[0]);
  const delta = changes(doc, next);
  const affected = [...new Set([...keys, ...Object.keys(operations(next))])]
    .sort()
    .filter(
      (key) => !all[key] || !operationsNext(key) || json(subset(doc, [key])) !== json(subset(next, [key])),
    );
  function operationsNext(key) {
    const { path, v } = all[key];
    return next.paths[path]?.[v];
  }
  output({ affected, delta });
} else if (command === 'extract') {
  const [by, value] = args;
  const affected = by === 'diff' ? load(value).affected : [];
  const selected = keys.filter((key) => {
    const { op, path } = all[key];
    return by === 'diff'
      ? affected.includes(key)
      : by === 'id'
        ? op.operationId === value
        : by === 'route'
          ? key === value
          : by === 'domain'
            ? op.tags?.includes(value)
            : by === 'resource'
              ? path.split('/').includes(value)
              : by === 'list' && args.slice(1).includes(key);
  });
  if (by === 'list') assert.equal(selected.length, args.slice(1).filter((x) => !x.startsWith('--')).length);
  assert(selected.length || by === 'schema', 'No matches');
  const contract = subset(doc, selected, by === 'schema' ? [value] : []);
  const supplemental = {
    rules: 'docs/decisions/contract-engineering.md',
    review: 'Check auth, cancellation, validation, wire and generated source independently.',
    taskPatch: selected.includes('PATCH /api/tasks/{taskItemId}')
      ? {
          intent: 'Omit goal to keep, null to clear, string to set. Preserve expectedVersion.',
          references: [
            'src/Coglatas.Web/Controllers/ProjectsController.cs',
            'src/Coglatas.Application/Projects/TaskCommandService.cs',
            'tests/Coglatas.Tests/Tenancy/HttpTenantIsolationTests.cs',
            'frontend/src/app/features/projects/task-intent.json',
          ],
        }
      : undefined,
  };
  output(args.includes('--spec') ? contract : { contract, supplemental });
} else throw Error('Expected normalize, check, diff or extract');
