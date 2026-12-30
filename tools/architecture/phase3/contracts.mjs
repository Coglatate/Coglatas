import {validateObservation,contractInputs} from '../evidence.mjs';
import {validateCompiler} from '../backend/replay.mjs';
// Advisory projection. Run from the repository root with the observer's combined evidence.
import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {git} from '../history.mjs';
import {json, owners, read} from '../registry.mjs';
import {route, validateContracts, validateKernel} from './placement.mjs';
import {angular, backend, engine, events, preload, source, unique} from './declarations.mjs';

const start = performance.now();
const [, , input, output] = process.argv;
if (!input || !output) throw Error('Expected raw observer directory and output directory');
const load = name => json(join(input, name + '.json'));
const inventory = load('inventory');
const {revision, production} = inventory;
const modules = new Set(inventory.modules.map(m => m.id));
if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(revision)) throw Error('Invalid observed revision');
const {ownership, gaps} = owners(json('architecture/modules.json'), production);
const summary = load('summary');
const edges = read(join(input, 'edges.jsonl')).trim().split(/\r?\n/).map(line => JSON.parse(line));
const stewardship = load('stewardship');
const tracked = git('ls-files', '-z', '--', 'src', 'frontend/src', 'tests', 'tools/projectide-preview').split('\0').filter(Boolean);
const trackedSet = new Set(tracked);
if (!production.every(p => trackedSet.has(p)) || gaps.length || inventory.gaps.length || summary.missing.length || summary.diagnostics.length ||
    summary.files !== production.length || summary.revision !== revision || summary.edges !== edges.length || summary.modules !== modules.size ||
    !edges.every(e => e.revision === revision) || !stewardship.every(e => e.revision === revision) ||
    inventory.modules.some(m => m.sourcePaths.some(p => ownership[p] !== m.id)))
  throw Error('Inconsistent observer inputs');
if (git('diff', '--name-only', revision, '--', 'src', 'frontend/src', 'tools/projectide-preview'))
  throw Error('Product differs from the observed revision');
const history = load('history');
if (history.last !== revision) throw Error('Wrong history revision');
const files = production.filter(p => p.endsWith('.cs') && !p.includes('/Migrations/'));
const frontend = production.filter(p => p.endsWith('.ts'));
const testPaths = tracked.filter(p =>
  /^(tests\/.*\.cs|frontend\/.*\.spec\.ts|tools\/projectide-preview\/test.*\.py)$/.test(p));
await preload([...files, ...frontend, ...testPaths]);
const compilations = load('compilations');
validateObservation(input);
validateCompiler(input);
if (compilations.length !== 5 || !compilations.every(c => c.publicTypes.length && !c.errors.length) ||
    !stewardship.length) throw Error('Missing backend evidence');
const declarations = backend(files, compilations, stewardship);
if (declarations.filter(d => d.modelOwner).length !== stewardship.length) throw Error('Missing model mapping');
const angularTypes = angular(frontend, edges.filter(e => e.type.startsWith('import') && e.resolution === 'resolved'));
const catalog = events([...files, ...frontend]);
const entries = [...declarations, ...angularTypes, ...catalog.rows, engine()];
const index = new Map();
const bySymbol = new Map();
const incoming = new Map();
const dependencies = new Map();
const add = (map, key, item) => {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(item);
};
for (const item of entries) {
  add(index, item.name, item.id);
  if (item.symbol) bySymbol.set(item.symbol, item);
}
for (const edge of edges) {
  if (edge.resolution !== 'resolved' || !ownership[edge.target] || !ownership[edge.source]) continue;
  add(dependencies, edge.source, edge.target);
  const item = bySymbol.get(edge.evidence.slice(0, edge.evidence.lastIndexOf('.')));
  if (item && item.paths.includes(edge.target)) add(incoming, item.id, edge);
}
const tests = new Map();
for (const path of testPaths) {
  for (const token of new Set(source(path).match(/\b[A-Za-z]+\.[A-Za-z]+\.v\d+\b|\b[A-Za-z_]\w*\b/g) ?? [])) {
    if (index.has(token)) add(tests, token, path);
  }
}

// Memoize reachability per declaration file. Cycles terminate without expanding all type paths.
const closure = new Map();
function reachable(path) {
  if (closure.has(path)) return closure.get(path);
  const paths = new Set([path]);
  for (const p of paths) for (const next of dependencies.get(p) ?? []) paths.add(next);
  paths.delete(path);
  const modules = unique([...paths].map(p => ownership[p]));
  closure.set(path, modules);
  return modules;
}
function format(row) {
  if (row.kind === 'event' || row.kind === 'engine' || row.name === 'DurableEventEnvelope')
    return 'JSON';
  if (row.modelOwner) return 'EF model only';
  if (row.id.startsWith('ts:')) return 'TypeScript type only';
  if (/Request$|Response$|Dto$|Envelope$/.test(row.name)) return 'HTTP JSON candidate. Check media type and OpenAPI.';
  return 'CLR. Wire exposure unverified.';
}

const records = entries.map(entry => {
  const {references, ...row} = entry;
  const refs = incoming.get(row.id) ?? [];
  const locations = unique(references ?? refs.map(e => e.location));
  const candidates = unique(locations.map(location => ownership[location.split(':')[0]]));
  const direct = unique(row.paths.flatMap(p => dependencies.get(p) ?? []));
  const transitive = unique(row.paths.flatMap(reachable));
  const currentOwner = ownership[row.path];
  if (row.paths.some(p => ownership[p] !== currentOwner && row.kind !== 'event'))
    throw Error('Ambiguous partial type ' + row.id);
  const providerEvidence = row.providerEvidence ?? refs.filter(e => e.type === 'implements').map(e => e.location);
  const providers = unique(providerEvidence.map(location => location.startsWith('external:')
    ? 'external:ProjectIDE' : ownership[location.split(':')[0]]));
  if (!['event', 'engine'].includes(row.kind)) providers.push(currentOwner);
  return {...row, currentOwner, format: format(row), consumerEvidence: locations, consumers: candidates,
    providers: unique(providers), providerEvidence,
    directFileDependencies: direct, reachableFileOwners: transitive,
    otherSameNameIds: index.get(row.name).filter(id => id !== row.id),
    changesInWindow: row.paths.map(p => history.changes[p] ?? 0),
    testNameHits: row.kind === 'engine' ? ['tools/projectide-preview/test_preview.py'] : unique((tests.get(row.name) ?? [])
      .filter(p => row.kind === 'event' || p.endsWith('.ts') === row.path.endsWith('.ts')))};
});

const profiles = {
  local: {wave: 0, mechanism: 'Keep source and namespace. Qualify each proposed public export separately.',
    risk: 'Accidental public API expansion', tests: ['API baseline', 'consumer compile and binary load']},
  port: {wave: 2, mechanism: 'Extract a narrow consumer port in place. Adapt the existing implementation.',
    risk: 'DI lifetime, stale authority or split transaction', tests: ['DI startup', 'revocation through commit', 'rollback', 'concurrency']},
  slice: {wave: 1, mechanism: 'Rehearse descriptor in an isolated consumer, keeping permit validation and journal commit local.',
    risk: 'Scope, offline and stale generation drift', tests: ['old consumer', 'scope change', 'stale permit', 'journal rollback']},
  provider: {wave: 3, mechanism: 'Keep old entry points and explicit mappings through the compatibility window.',
    risk: 'Wire, source, binary, identity or enum drift', tests: ['assembly compatibility', 'schema diff', 'omission vs null', 'old and new callers', 'error and scope parity']},
  data: {wave: 0, mechanism: 'Review semantic owner in place. Keep tracking and migrations together.',
    risk: 'Persistence drift or loss of atomicity', tests: ['model diff', 'migration replay', 'tenant filter and transaction tests']},
  event: {wave: 4, mechanism: 'Version payload at publisher. Keep envelope and existing readers.',
    risk: 'Unsupported event, leakage or replay failure', tests: ['old payload replay', 'unknown version', 'redaction', 'duplicate', 'ordering', 'atomic enqueue']},
  adapter: {wave: 4, mechanism: 'Pin the runner and schema. Keep the integration adapter local.',
    risk: 'Encoding or engine mismatch', tests: ['UTF-8 byte spans', 'diagnostic and success', 'version rejection']},
  unresolved: {wave: null, mechanism: 'Hold at original location.', risk: 'Semantic owner unresolved',
    tests: ['review producers and callers', 'qualify behavior before placement']},
};
const migrations = records.map(row => {
  const {id, currentOwner, path, consumers, providers} = row;
  const placement = route(row);
  const {decision, proposedOwner} = placement;
  const move = proposedOwner && currentOwner !== proposedOwner;
  const profile = !proposedOwner ? 'unresolved' : row.modelOwner ? 'data' : row.kind === 'event' ? 'event'
    : currentOwner === 'interaction' && ['QueryDescriptor', 'RendererId', 'ActionContractId'].includes(row.name) ? 'slice'
    : row.kind === 'engine' ? 'adapter' : decision === 'RELOCATE_TO_CONSUMER' ? 'port'
    : move || row.format.startsWith('HTTP') ? 'provider' : 'local';
  const requirements = [];
  if (row.name === 'OptionalString' || row.name === 'OptionalInt64')
    requirements.push('Task PATCH omitted vs explicit null vs value and invalid type');
  if (row.name === 'ActivateProjectRequest')
    requirements.push('required expected version, unknown property, stale authority and conflict');
  if (row.kind === 'enum') requirements.push('wire representation, unknown value and persisted ordinals');
  if (/Page$|PagedResponse/.test(row.name)) requirements.push('empty, last page, ordering and cursor scope');
  if (row.path.endsWith('/ProjectIdentities.cs')) requirements.push('UUID v4, invalid variant and round trip');
  if (row.name === 'DurableRealtimeEvent' || row.name === 'DurableEventEnvelope')
    requirements.push('SignalR payload schema, old reader and numeric precision');
  return {id, currentOwner, ...placement, providers, consumers, path,
    proposedLocation: !move || row.modelOwner || row.name === 'IdempotencyRecordConfiguration' ? path : proposedOwner + '/' +
      ({port: 'Application/Ports', event: 'Contracts/Events'}[profile] ?? 'Contracts'),
    dependencyChange: !move ? 'Keep existing dependencies.' :
      'Review consumers of ' + currentOwner + ' against ' + proposedOwner + '. No new project reference.',
    readiness: decision === 'DEFER' || !providers.length ? 'BLOCKED' : 'PROPOSED', profile, ...profiles[profile], tests: [...profiles[profile].tests, ...requirements]};
});
validateContracts(records, migrations, modules);

const kernelGroups = [
  ['identifiers', 'STANDARD_LIBRARY', /\bGuid\b/],
  ['results', 'MODULE_LOCAL', ['Result']],
  ['errors', 'CONTRACT_ONLY', ['ApplicationErrorDetail', 'ApiErrorEnvelope', 'ErrorResponse']],
  ['entity-bases', 'MODULE_LOCAL', ['Entity', 'AuditableEntity', 'SoftDeletableEntity', 'ITenantEntity']],
  ['execution-context', 'PLATFORM', ['ICurrentTenant', 'ICurrentTenantAccessor', 'ICurrentUser']],
  ['correlation', 'STANDARD_LIBRARY', /\bCorrelationId\b/],
  ['versions', 'MODULE_LOCAL', /\b(?:ExpectedVersion|ExpectedVersionNo)\b/],
  ['envelopes', 'CONTRACT_ONLY', ['DurableEventEnvelope', 'ITransactionalOutbox']],
  ['module-registration', 'REJECTED', /\bIServiceCollection\b/],
  ['clock', 'DEFERRED', ['IClock']],
  ['pagination', 'CONTRACT_ONLY', ['PagedResponse', 'FeedbackPage', 'AqManagementPage', 'WorkspaceAdmissionPage']],
];
const kernel = kernelGroups.map(([id, decision, match]) => {
  const lexical = match instanceof RegExp;
  const selected = lexical ? [] : records.filter(r => r.symbol && match.includes(r.name));
  const references = lexical ? files.flatMap(p => {
    const code = source(p);
    const position = code.search(match);
    return position < 0 ? [] : [p + ':' + code.slice(0, position).split('\n').length];
  }) : unique(selected.flatMap(row => row.consumerEvidence));
  const consumers = unique(references.map(location => ownership[location.split(':')[0]]));
  const paths = unique([...references.map(location => location.split(':')[0]), ...selected.flatMap(s => s.paths)]);
  return {id, decision, method: lexical ? 'first lexical hit per file' : 'Roslyn observer',
    declarations: selected.map(r => r.id), references, consumers,
    contextCandidates: consumers.length, independentlyQualifiedCount: 0, acceptedIndependentContexts: [],
    changeEvidence: paths.filter(path => history.changes[path]).map(path => [path, history.changes[path]])};
});
kernel.forEach(validateKernel);
const totals = rows => Object.fromEntries(unique(rows).map(key => [key, rows.filter(r => r === key).length]));
const shared = migrations.filter(row => row.currentOwner === 'shared');
const report = {revision, roslynDeclaredPublic: declarations.length, angularNamedTypes: angularTypes.length,
  unverifiedPublishers: records.filter(r => r.kind === 'event' && !r.providers.length).map(r => r.name),
  engineAdapter: 1, catalogEvents: catalog.rows.length, missingClient: catalog.missingClient, extraClient: catalog.extraClient,
  sharedPaths: inventory.modules.find(m => m.id === 'shared').sourcePaths.length,
  sharedDeclarations: shared.length, sharedDecisions: totals(shared.map(r => r.decision)),
  sharedDestinations: totals(shared.map(r => r.proposedOwner ?? 'DEFER')),
  total: records.length, decisions: totals(migrations.map(r => r.decision)),
  kernelCandidateOwnerCounts: Object.fromEntries(kernel.map(k => [k.id, k.contextCandidates]))};
mkdirSync(output, {recursive: true});
function save(name, value) {
  writeFileSync(join(output, name + '.json'), JSON.stringify(value, null, 2) + '\n');
}
save('contract-inventory', {revision, records});
save('contract-inputs', contractInputs(input,join(output,'contract-inventory.json')));
save('contract-migration-map', {revision, migrations});
save('contract-ownership', {revision, proposals: migrations.map(({id, currentOwner, proposedOwner, decision}) =>
  ({id, currentOwner, proposedOwner, decision}))});
save('kernel-candidates', {revision, kernel});
save('contract-summary', report);
console.log(JSON.stringify(report));
if (process.env.CK_PROFILE === '1') console.error(JSON.stringify({
  elapsedMs: Math.round(performance.now() - start), peakRssKiB: process.resourceUsage().maxRSS}));
