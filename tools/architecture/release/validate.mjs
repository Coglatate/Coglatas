// CK-07 synthetic product composition record. The only trusted schema is compiled here.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';

const object = properties => ({
  type: 'object', required: Object.keys(properties), additionalProperties: false, properties
});
const list = (items, minItems = 0) => ({ type: 'array', minItems, items });
const string = pattern => ({ type: 'string', pattern: '^(?:' + pattern + ')(?![\\s\\S])' });
const token = string('[a-z][a-z0-9.-]{0,95}');
const version = string('(?:0|[1-9][0-9]{0,8})(?:\\.(?:0|[1-9][0-9]{0,8})){2}');
const digest = string('sha256:[0-9a-f]{64}');
const git = object({
  repository: string('https://[a-zA-Z0-9.-]+/[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+'),
  algorithm: { enum: ['sha1', 'sha256'] },
  oid: string('(?=0*[1-9a-f])(?:[0-9a-f]{40}|[0-9a-f]{64})')
});
const subject = { id: token, package: token, version, source: git, digest };
const epoch = { type: 'integer', minimum: 0, maximum: 2147483647 };
const supported = object({ id: token, version, epochs: list(epoch, 1) });
const pair = { consumer: token, provider: token };
const component = object({ ...subject, dependencies: list(token), migrations: list(token) });

export const schema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'urn:coglatate:coglatas:product-candidate:1',
  ...object({
    profile: { enum: ['product-candidate-v1'] },
    manifest: object({ product: token, version, components: list(component, 1) }),
    lock: list(component, 1),
    matrix: object({
      supported: list(supported, 1),
      pairs: list(object({ ...pair, consumerVersion: version, providerVersion: version }))
    }),
    migrations: object({
      current: epoch, target: epoch,
      steps: list(object({ id: token, owner: token, from: epoch, to: epoch }))
    }),
    evidence: list(object({
      ...subject, provenance: digest, sbom: digest, tests: digest, result: { enum: ['pass'] }
    }), 1),
    candidate: object({ product: token, version, inputs: digest, rollback: list(object(subject), 1) })
  })
};

// Walk only the closed shapes above. No external schemas, extensions or coercion.
function checkShape(field, value, path) {
  if (field.enum) return field.enum.includes(value) ? [] : [path];
  if (field.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return [path];
    const extras = Object.keys(value).filter(key => !Object.hasOwn(field.properties, key));
    return [
      ...extras.map(key => path + '.' + key),
      ...field.required.flatMap(key => checkShape(field.properties[key], value[key], path + '.' + key))
    ];
  }
  if (field.type === 'array') {
    if (!Array.isArray(value) || value.length < field.minItems) return [path];
    return value.flatMap((entry, index) => checkShape(field.items, entry, path + '[' + index + ']'));
  }
  if (field.type === 'integer') {
    return Number.isInteger(value) && value >= field.minimum && value <= field.maximum ? [] : [path];
  }
  return field.type === 'string' && typeof value === 'string' && new RegExp(field.pattern).test(value)
    ? [] : [path];
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}

export function identity(bundle) {
  const candidate = { ...bundle.candidate };
  delete candidate.inputs;
  return 'sha256:' + createHash('sha256').update(JSON.stringify(canonical({ ...bundle, candidate }))).digest('hex');
}

export function validate(bundle, expectedIdentity) {
  const errors = checkShape(schema, bundle, '$').map(path => 'invalid field ' + path);
  if (errors.length) return errors;
  const { manifest, lock, matrix, evidence, migrations, candidate } = bundle;
  if (expectedIdentity !== undefined && expectedIdentity !== candidate.inputs) errors.push('unexpected candidate');
  if (identity(bundle) !== candidate.inputs || manifest.product !== candidate.product ||
      manifest.version !== candidate.version) errors.push('candidate identity mismatch');

  function index(rows, label, key = row => row.id) {
    const result = new Map(rows.map(row => [key(row), row]));
    if (result.size !== rows.length) errors.push('duplicate ' + label);
    return result;
  }
  const selected = index(manifest.components, 'component');
  const resolved = index(lock, 'lock');
  const receipts = index(evidence, 'evidence');
  const prior = index(candidate.rollback, 'rollback');
  const support = index(matrix.supported, 'support', row => row.id + '@' + row.version);
  index(matrix.pairs, 'pair', p => [p.consumer, p.consumerVersion, p.provider, p.providerVersion].join('/'));
  index(lock, 'package', row => row.package);
  index(migrations.steps, 'migration');
  for (const set of [resolved, receipts, prior]) {
    if (set.size !== selected.size || [...selected.keys()].some(id => !set.has(id))) {
      errors.push('component set mismatch');
    }
  }
  for (const row of [...lock, ...prior.values()]) {
    if (row.source.oid.length !== (row.source.algorithm === 'sha1' ? 40 : 64)) {
      errors.push('source algorithm mismatch ' + row.id);
    }
  }
  let current = migrations.current;
  for (const step of migrations.steps) {
    if (!selected.has(step.owner) || step.from !== current || step.to !== current + 1) {
      errors.push('unsupported migration ' + step.id);
    }
    current = step.to;
  }
  if (current !== migrations.target) errors.push('unreachable migration target');

  for (const [id, item] of selected) {
    if (!isDeepStrictEqual(resolved.get(id), item)) errors.push('lock drift ' + id);
    if (Object.keys(subject).some(k => !isDeepStrictEqual(receipts.get(id)?.[k], item[k]))) {
      errors.push('evidence subject mismatch ' + id);
    }
    const owned = migrations.steps.filter(step => step.owner === id).map(step => step.id);
    if (!isDeepStrictEqual(item.migrations, owned)) errors.push('migration ownership mismatch ' + id);
    if (!support.get(id + '@' + item.version)?.epochs.includes(current)) errors.push('incompatible ' + id);
    const old = prior.get(id);
    const epochs = support.get(id + '@' + old?.version)?.epochs;
    if (old?.package !== item.package || !epochs?.includes(current) || !epochs.includes(migrations.current) ||
        (old.version === item.version && (old.digest !== item.digest || !isDeepStrictEqual(old.source, item.source)))) {
      errors.push('incompatible rollback ' + id);
    }
    index(item.dependencies, 'dependency', dep => dep);
    for (const dep of item.dependencies) {
      const allowed = matrix.pairs.some(p => p.consumer === id && p.provider === dep &&
        p.consumerVersion === item.version && p.providerVersion === selected.get(dep)?.version);
      const reversible = matrix.pairs.some(p => p.consumer === id && p.provider === dep &&
        p.consumerVersion === old?.version && p.providerVersion === prior.get(dep)?.version);
      if (!reversible) errors.push('unsupported rollback dependency ' + id + ' -> ' + dep);
      if (dep === id || !allowed) errors.push('unsupported dependency ' + id + ' -> ' + dep);
    }
  }
  return errors;
}

if (import.meta.main) {
  if (process.argv[2] === '--schema') console.log(JSON.stringify(schema, null, 2));
  else {
    const file = process.argv[2] ?? new URL('../../../architecture/release/candidate.json', import.meta.url);
    const findings = validate(JSON.parse(readFileSync(file, 'utf8')), process.argv[3]);
    console.log(JSON.stringify({ rule: 'ARCH-012', findings, trust: 'UNVERIFIED' }));
    if (findings.length) process.exitCode = 1;
  }
}
