import test from 'node:test';
import assert from 'node:assert/strict';
import {route, validateContracts, validateKernel} from '../../tools/architecture/phase3/placement.mjs';
import {events, engine} from '../../tools/architecture/phase3/declarations.mjs';

const ids = new Set(['auth', 'api', 'shared', 'task', 'persistence', 'files', 'outbox', 'messaging', 'realtime']);
const path = 'src/Coglatas.Application/Common/Interfaces/IAuthRepositories.cs';
const declarations = ['IUserRepository', 'ITaskCommandUnitOfWork', 'IUnitOfWork', 'IFuturePort'].map(name =>
  ({id: 'test:' + name, name, currentOwner: 'shared', path, kind: 'interface'}));
const placements = declarations.map(d => ({id: d.id, currentOwner: d.currentOwner, ...route(d)}));

test('mixed source files separate concerns and hold unfamiliar contracts', () => {
  assert.deepEqual(placements.map(p => p.proposedOwner), ['auth', 'task', null, null]);
  for (const name of ['Entity', 'AuditableEntity', 'SoftDeletableEntity', 'ITenantEntity', 'IUnitOfWork'])
    assert.equal(route({...declarations[0], name}).decision, 'DEFER');
  assert.equal(placements[3].decision, 'DEFER');
  validateContracts(declarations, placements, ids);
  for (const proposedOwner of ['shared', 'api', 'kernel', 'unknown']) {
    const invalid = structuredClone(placements);
    invalid[1].proposedOwner = proposedOwner;
    assert.throws(() => validateContracts(declarations, invalid, ids), /Unjustified/);
  }
  assert.throws(() => validateContracts(declarations, placements.slice(1), ids), /Incomplete/);
  assert.throws(() => validateContracts(declarations, [...placements.slice(1), placements[1]], ids), /duplicate/);
});

test('storage and envelope semantics do not migrate together', () => {
  const entry = {path: 'Application/Realtime/RealtimeContracts.cs', currentOwner: 'realtime', kind: 'interface'};
  assert.equal(route({...entry, name: 'IOutboxEventRepository'}).proposedOwner, 'outbox');
  assert.equal(route({...entry, name: 'DurableEventEnvelope', kind: 'record'}).proposedOwner, 'realtime');
  assert.equal(route({...entry, name: 'Messaging.MessageCreated.v1', kind: 'event'}).proposedOwner, 'messaging');
  for (const name of ['Unknown.Update.v1', 'Projects.TaskChanged.v2', 'Messaging.Unknown.v1'])
    assert.equal(route({...entry, name, kind: 'event'}).decision, 'DEFER');
});

test('backend event names match the Angular union, without asserting payload parity', () => {
  const catalog = events();
  assert.ok(catalog.rows.length > 0);
  assert.equal(new Set(catalog.rows.map(r => r.name)).size, catalog.rows.length);
  assert.deepEqual(catalog.missingClient, []);
  assert.deepEqual(catalog.extraClient, []);
  assert.equal(engine().name, 'projectide-execution/1');
});

test('Kernel admission requires distinct reviewed consumers, dependency and compatibility evidence', () => {
  const row = {decision: 'KERNEL', consumers: ['files', 'task'], acceptedIndependentContexts: ['files', 'task'],
    dependencies: ['BCL'], owner: 'fixture', semanticReview: 'review', versionPolicy: 'v1',
    parityTests: 'equivalence', benefitOverBcl: 'approved evidence'};
  validateKernel(row);
  for (const invalid of [{acceptedIndependentContexts: ['task', 'task']}, {dependencies: ['EF']},
    {acceptedIndependentContexts: ['task', 'unknown']}, {semanticReview: ''}, {benefitOverBcl: null},
    {parityTests: undefined}, {versionPolicy: ' '}, {owner: ''}, {decision: 'UNSUPPORTED'}])
    assert.throws(() => validateKernel({...row, ...invalid}));
});

test('reviewed data owners preserve original EF attribution in the evidence', () => {
  for (const [name, currentOwner, modelOwner, proposedOwner] of [
    ['SystemSetting', 'shared', 'persistence', 'iam'],
    ['ExportPackageGrant', 'integration', 'tenant', 'student'],
  ]) {
    const entry = {name, symbol: 'Coglatas.Domain.Entities.' + name, currentOwner, modelOwner, path, kind: 'class'};
    const result = route(entry);
    assert.equal(result.proposedOwner, proposedOwner);
    assert.equal(entry.modelOwner, modelOwner);
    assert.equal(route({...entry, symbol: 'Other.' + name}).proposedOwner, modelOwner);
  }
});
