import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { graph } from '../graph.mjs';
import { writePolicy } from './write-policies.mjs';

// Canonicalized from #3915 at 11107b849 with #3916 at 7fd3ea3d2.
// The combined candidate relocates 14 ProjectRepository writes (+44), one security event (+2)
// and one export grant (+73). All 16 statements are unchanged relative to 74ec8bb8.
// A count-preserving target, scope or location change also requires review.
const baseline = {
  relationships: 'd2c2553533df8e257368a7411ee4eb6b10f10c15013a260b0dcaa3e01cbe4734',
  sites: '7d8a09542dfc6bf8ea6cdd3b1e519f337ea1a2dbd40a749ff78622aa0c016caf',
  migrations: 'f95874818b89c6fa68fcb5048357e651478cf4bdc675f94478b54ebbada17ad9',
  resources: 'd80a9371138ac2154efcf12e5afe3053c5e6bb395e511c1ef8c2bb86e2f7d8af',
};
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const sorted = a => [...new Set(a)].sort();
const counts = (rows, field) => Object.fromEntries(sorted(rows.map(r => r[field]))
  .map(k => [k, rows.filter(r => r[field] === k).length]));
const fkId = f => f.table + '(' + f.columns.join(',') + ') -> ' + f.principal + '(' + f.principalKey.join(',') + ')';
const writeId = e => [e.location, e.evidence, e.table, e.from, e.to].join('|');
const diagnostic = e => hash(['ARCH-005', e.from + ' -> ' + e.to, [e.type, e.source, e.evidence]]);
const pg = 'PostgreSql/';
const controls = {
  auth: pg + 'InviteAcceptancePostgreSqlTests', group: 'Groups/GroupServiceUpdateValidationTests.PostgreSql',
  task: pg + 'TaskV1PostgreSqlAcceptanceTests', audit: pg + 'AuditFilterPostgreSqlTests',
  workspace: pg + 'WorkspaceMemberManagementHostedHttpTests', project: pg + 'Wpc02AProjectGovernancePostgreSqlTests',
  tenant: pg + 'TenantAdministrationCurrentAuthorityPostgreSqlTests', planning: pg + 'ResearchPlanPostgreSqlTests',
  student: 'StudentRecords/StudentRecordRestrictedTests', projectide: pg + 'SecurityEvaluationPersistencePostgreSqlTests',
  messaging: pg + 'WorkspaceChannelMessagingPostgreSqlTests', calendar: pg + 'EventRepositoryContractPostgreSqlTests',
  forms: 'Aq/AqPublicSurveyHostedPostgreSqlTests', feedback: 'Aq/FeedbackCsvHostedPostgreSqlTests',
  files: pg + 'FileSelectionScopeHostedHttpTests', notification: pg + 'CanonicalNotificationFilterPostgreSqlTests',
  iam: pg + 'Wpc02BCapabilityGrantWorkspaceGeneralPostgreSqlTests', integration: 'Integrations/IntegrationServiceTests',
  announcement: pg + 'AnnouncementAudienceSecurityPostgreSqlTests', artifact: pg + 'TaskStateListArtifactPostgreSqlTests',
  persistence: pg + 'Wpc02CCanonicalProjectCreatePostgreSqlTests',
};
const membership = new Set(['channel_members','conversation_members','group_members','project_members',
  'tenant_users','workspace_members']);
const business = new Set(['projects','task_items','milestones','workspaces','groups','channels','attachments',
  'file_objects','activity_events','presentations','artifacts','notifications','form_submission_values',
  'form_submissions','form_versions','workspace_survey_publications']);

export function classifyKey(f) {
  const { table, principal, columns, principalKey, deleteBehavior } = f;
  assert(f.from && f.to && f.from !== f.to && table && principal && columns.length &&
    columns.length === principalKey.length, 'Incomplete cross-owner constraint');
  const tenant = columns.indexOf('TenantId');
  const tenantKey = tenant >= 0 && (principalKey[tenant] === 'TenantId' ||
    (principal === 'tenants' && principalKey[tenant] === 'Id'));
  const tenantScope = tenantKey ? 'Tenant equality or tenant existence for a populated key. Verify authority separately.'
    : 'No tenant equality enforced by this FK. Check tenant, global identity or inherited scope in the operation.';
  const deletion = {
    SetNull: 'Allow detachment. Reauthorize surviving rows and preserve required history.',
    Restrict: 'Block principal deletion with dependents. Review retention and cleanup order.',
    NoAction: 'Retain database check at constraint time. Verify deferrability separately.',
    Cascade: 'Delete dependents with principal. Assert containment, scope and rollback.',
  }[deleteBehavior];
  assert.equal(typeof deletion, 'string', 'Unknown delete action');
  let role, invariant;
  if (table === 'audit_logs' || table === 'security_events') {
    role = 'AUDIT_REFERENCE';
    invariant = 'Preserve the record and attributable scope after optional actor or parent detachment.';
  } else if (principal === 'tenant_users' ||
    (principal === 'users' && membership.has(table) && columns.includes('UserId'))) {
    role = 'MEMBERSHIP_INTEGRITY';
    invariant = 'Preserve member identity. Existence does not establish active membership or role.';
  } else if (principal === 'users') {
    role = 'IDENTITY_REFERENCE';
    invariant = 'Attribute ' + columns.join(',') + ' to an existing identity when present. Check active account separately.';
  } else if (principal === 'research_plan_revisions' || principal === 'activity_logs' ||
    principal === 'artifact_findings') {
    role = 'HISTORICAL_REFERENCE';
    invariant = 'Preserve exact evidence or revision provenance across subsequent edits.';
  } else if (tenantKey) {
    role = 'TENANT_ISOLATION';
    invariant = 'Reject a populated reference to a different tenant. Retain key order and remaining scope components.';
  } else if (business.has(principal)) {
    role = deleteBehavior === 'SetNull' ? 'CROSS_CONTEXT_REFERENCE' : 'BUSINESS_REFERENTIAL_INTEGRITY';
    invariant = 'Preserve ' + table + ' association with ' + principal + ' when populated. Verify parent lifecycle and scope.';
  } else throw Error('Unreviewed cross-owner constraint ' + fkId(f));
  return {
    role, tenantKey, tenantScope, invariant, deletion,
    recommendation: role === 'IDENTITY_REFERENCE' && deleteBehavior === 'Restrict' ? 'KEEP' : 'KEEP_WITH_EXPLICIT_CONTRACT',
    transaction: 'Validate scope before dependent staging. Serialize conflicting parent removal or reject atomically.',
    migration: 'Joint review by ' + f.from + ' and ' + f.to + '. Retain FK, principal key and delete action in shared migrations.',
  };
}

export function validateKeys(model, decisions) {
  const expected = model.filter(f => f.from !== f.to).map(fkId).sort();
  assert.deepEqual(decisions.map(fkId).sort(), expected, 'FK coverage');
  assert.equal(new Set(expected).size, expected.length, 'Duplicate FK decision');
  const sources = new Map(model.map(f => [fkId(f), f]));
  for (const row of decisions) {
    const original = sources.get(fkId(row));
    for (const field of ['from', 'to', 'deleteBehavior', 'nullable', 'cardinality'])
      assert.deepEqual(row[field], original[field], 'FK metadata mismatch ' + field);
    const policy = classifyKey({ ...original, columns: original.properties, principalKey: original.targetProperties });
    for (const field of Object.keys(policy)) assert.equal(row[field], policy[field], 'FK policy mismatch ' + field);
  }
}

export function compareCatalog(model, catalog) {
  const index = rows => {
    const map = new Map();
    for (const row of rows) {
      assert(row.table && row.principal && row.columns.length && row.columns.length === row.principalKey.length);
      assert.equal(row.columns.length, row.nullable.length);
      assert(row.nullable.every(v => typeof v === 'boolean') && typeof row.deleteBehavior === 'string');
      const id = fkId(row);
      assert(!map.has(id), 'Ambiguous physical relationship ' + id);
      map.set(id, row);
    }
    return map;
  };
  const ef = index(model), pgKeys = index(catalog);
  const missing = [], extra = [], changed = [];
  let matched = 0;
  for (const [id, expected] of ef) {
    const actual = pgKeys.get(id);
    if (!actual) missing.push(id);
    else if (isDeepStrictEqual(expected.nullable, actual.nullable) &&
      expected.deleteBehavior === actual.deleteBehavior) matched++;
    else changed.push({ id, expected, actual });
  }
  for (const id of pgKeys.keys()) if (!ef.has(id)) extra.push(id);
  return { matched, missing: missing.sort(), extra: extra.sort(), changed,
    status: missing.length || extra.length || changed.length ? 'DRIFT_REVIEW' : 'MATCH' };
}

function keysFor(tables, edges, revision) {
  const observations = edges.filter(e => e.type === 'foreignKey');
  const result = [];
  for (const t of tables.values()) {
    for (const k of t.foreignKeys) {
      const target = tables.get(k.principal);
      assert.equal(k.proposedOwner, target.proposedOwner, 'FK principal owner');
      assert.equal(k.target, target.source, 'FK declaration');
      const evidence = t.table + '(' + k.columns.join(',') + ') -> ' + k.principal + ' (' + k.deleteBehavior + ')';
      const matches = observations.filter(e => e.evidence === evidence && e.source === t.source && e.target === k.target &&
        e.resolution === 'resolved' && e.from === t.proposedOwner && e.to === k.proposedOwner);
      assert.equal(matches.length, 1, evidence);
      assert.equal(typeof k.unique, 'boolean', 'Replay #3915 with the Phase III-A EF metadata patch');
      assert.equal(k.nullable.length, k.columns.length);
      assert(k.nullable.every(flag => typeof flag === 'boolean'));
      assert.equal(k.required, !k.nullable.some(Boolean));
      assert.equal(k.columns.length, k.physicalColumns.length);
      assert.equal(k.principalKey.length, k.physicalPrincipalKey.length);
      const key = { table: t.table, columns: k.physicalColumns, principal: k.principal,
        principalKey: k.physicalPrincipalKey, nullable: k.nullable, deleteBehavior: k.deleteBehavior };
      const row = { id: fkId(key), revision, ...key, from: t.proposedOwner, to: k.proposedOwner,
        entity: t.entity, targetEntity: target.entity, properties: k.columns, targetProperties: k.principalKey,
        evidence, location: matches[0].location, source: t.source, target: k.target, required: k.required,
        cardinality: k.unique ? 'one-to-one' : 'many-to-one', sourceTenantId: t.tenantId,
        targetTenantId: target.tenantId, queryFilter: t.queryFilter };
      result.push(row);
    }
  }
  assert.equal(result.length, observations.length, 'Unmatched FK observation');
  assert.equal(new Set(result.map(r => r.id)).size, result.length, 'Duplicate FK');
  return result;
}

function classifyRelationships(model, tables) {
  return model.filter(row => row.from !== row.to).map(row => {
    const t = tables.get(row.table), target = tables.get(row.principal);
    const tests = sorted([controls[row.from], controls[row.to]].filter(Boolean))
      .map(name => 'tests/Coglatas.Tests/' + name + '.cs');
    assert(tests.length && tests.every(path => existsSync(path)), 'Related controls for ' + row.id);
    return { ...row, ...classifyKey({ ...row, columns: row.properties, principalKey: row.targetProperties }),
      relatedSuites: tests, directConstraintTest: 'UNVERIFIED',
      operationEvidence: sorted(t.stagedWrites.concat(target.stagedWrites)),
      checks: ['Reject missing principal on dependent insert or update.', 'Delete principal in a rollback fixture.',
        'Race membership removal and recheck scope on a fresh connection.'],
    };
  });
}

export function validateWrites(sites, decisions) {
  assert.deepEqual(decisions.map(r => r.id).sort(), sites.map(writeId).sort(), 'Write coverage');
  assert.equal(new Set(decisions.map(r => r.id)).size, decisions.length, 'Duplicate decision');
  for (const r of decisions) {
    assert.equal(r.id, writeId(r), 'Write identity mismatch');
    assert.equal(r.approved, false, 'Static analysis cannot grant permission');
    assert.notEqual(r.category, 'UNAUTHORIZED_DIRECT_WRITE', 'Unauthorized write');
    const policy = writePolicy(r.location);
    for (const field of Object.keys(policy)) assert.equal(r[field], policy[field], 'Decision mismatch ' + field);
  }
}

function writesFor(sites, edges, tables) {
  const sources = new Map();
  const rows = sites.map(e => {
    const policy = writePolicy(e.location);
    const t = tables.get(e.table);
    assert.equal(t.proposedOwner, e.to);
    assert.equal(e.target, t.source);
    assert(e.evidence.startsWith(t.entity + '.'));
    assert.equal(e.location.split(':')[0], e.source);
    assert(existsSync(policy.test), policy.test);
    if (!sources.has(e.source)) sources.set(e.source, readFileSync(e.source, 'utf8').split(/\r?\n/));
    const region = sources.get(e.source).slice(0, Number(e.location.split(':').at(-1))).reverse();
    const symbol = region.find(l => /^public .*class /.test(l)).match(/class (\w+)/)[1];
    const method = region.find(l => /^    (?:public|private|internal|protected).*?\w+\s*\(/.test(l));
    assert.equal(method.match(/(\w+)\s*\(/)[1], policy.method, e.location);
    const contract = symbol === 'DbAuditLogger' ? 'IAuditLogger' : 'I' + symbol;
    const refs = edges.filter(c => c.type === 'call' &&
      c.evidence.endsWith('.' + contract + '.' + policy.method)).map(c => c.location);
    return { ...e, id: writeId(e), symbol: symbol + '.' + policy.method, ...policy,
      callerCandidates: sorted(refs), entity: t.entity, mechanism: e.evidence.split('.').at(-1),
      diagnostic: diagnostic(e), approved: false, authorizationThroughCommit: 'UNVERIFIED',
      rollbackRequirement: 'On denial or failed commit verify no partial effects in a fresh context. Resolve ambiguous commit before retry.',
    };
  });
  validateWrites(sites, rows);
  return rows;
}

function resourcesFor(tables, edges, writes) {
  return [...tables.values()].map(t => {
    const references = edges.filter(e => e.table === t.table && !e.source.endsWith('Seed.cs'));
    const staged = references.filter(e => e.type === 'write');
    const related = writes.filter(e => e.table === t.table);
    const proposal = { system_settings: 'iam', export_package_grants: 'student' }[t.table] ?? t.proposedOwner;
    return {
      table: t.table, entity: t.entity, revision: t.revision, currentProposal: t.proposedOwner,
      proposedSteward: proposal, ratification: 'PENDING', implementation: 'AppDbContext',
      observedReferences: sorted(references.filter(e => e.type === 'data').map(e => e.location)),
      proposedReadContract: 'Owner-scoped query or explicitly authorized projection through ' + proposal,
      proposedWriteContract: 'Owner command or separately reviewed synchronous coordinator for ' + proposal,
      observedStagingOwners: sorted(staged.map(e => e.from)), modificationEntryPoints: sorted(staged.map(e => e.location)),
      permittedReaders: null, permittedWriters: null, approvedExceptions: null,
      migrationOwner: 'Coglatas.Infrastructure with ' + proposal + ' review',
      authorization: t.tenantId ? 'Current tenant plus operation and target authority.' :
        'Establish inherited or global scope and operation authority independently.',
      atomicity: 'Keep parent transaction, mandatory audit and required outbox. Validate before separation.',
      crossOwnerCommands: related.map(r => ({ site: r.id, coordinator: r.coordinator, authority: r.authorization })),
      constraints: t.foreignKeys.map(k => k.principal),
    };
  });
}

function sensitivity(resources, model, decisions) {
  const stewards = new Map(resources.map(t => [t.table, t.proposedSteward]));
  const adapters = new Map([['GroupRepository','group'], ['ChannelRepository','messaging'],
    ['ResearchPlanRepository','planning']]);
  const proposed = decisions.map(e => ({ source: adapters.get(e.symbol.split('.')[0]) ?? e.from,
    target: stewards.get(e.table), type: e.type, location: e.location, resolution: e.resolution }));
  const cross = proposed.filter(e => e.source !== e.target);
  return {
    tableProposals: resources.filter(t => t.currentProposal !== t.proposedSteward)
      .map(t => [t.table, t.currentProposal, t.proposedSteward]),
    adapterProposals: Object.fromEntries(adapters),
    crossOwnerKeys: model.filter(k => stewards.get(k.table) !== stewards.get(k.principal)).length,
    nonSeed: cross.length, cycles: graph(cross).cycles,
  };
}

export function qualifyData(directory, output, catalogPath) {
  const read = name => readFileSync(join(directory, name), 'utf8');
  const rows = JSON.parse(read('stewardship.json'));
  const edges = read('edges.jsonl').trim().split('\n').map(line => JSON.parse(line));
  const migrations = JSON.parse(read('migrations.json'));
  const revision = rows[0].revision;
  assert(/^[a-f0-9]{40}$/.test(revision) && [...rows, ...edges].every(e => e.revision === revision), 'Mixed revisions');
  const tables = new Map(rows.map(t => [t.table, t]));
  const owners = new Set(JSON.parse(readFileSync('architecture/modules.json', 'utf8')).modules.map(m => m.id));
  assert.equal(tables.size, rows.length);
  assert(rows.every(t => owners.has(t.proposedOwner)));
  const allWrites = edges.filter(e => e.type === 'write');
  const cross = allWrites.filter(e => e.resolution === 'resolved' && e.from && e.to && e.from !== e.to);
  const sites = cross.filter(e => !e.source.endsWith('Seed.cs'));
  const fingerprints = {
    relationships: hash(rows.flatMap(t => t.foreignKeys.map(k =>
      [t.table, k.columns, k.principal, k.principalKey, k.deleteBehavior, t.proposedOwner, k.proposedOwner].join('|'))).sort()),
    sites: hash(cross.map(writeId).sort()),
    migrations: hash(migrations.toSorted()),
    resources: hash(rows.map(t => [t.table,t.entity,t.proposedOwner,t.tenantId,t.queryFilter].join('|')).sort()),
  };
  assert.deepEqual(fingerprints, baseline, 'Reconcile ownership or source drift against #3915 before reuse');
  const migrationSources = migrations.map(m => 'src/Coglatas.Infrastructure/Persistence/Migrations/' + m + '.cs');
  assert(migrationSources.every(path => existsSync(path)), 'Registered migration missing source');
  const model = keysFor(tables, edges, revision);
  const classified = classifyRelationships(model, tables);
  validateKeys(model, classified);
  const catalog = catalogPath ? compareCatalog(model, JSON.parse(readFileSync(catalogPath, 'utf8'))) : { status: 'NOT_RUN' };
  const decisions = writesFor(sites, edges, tables);
  const resources = resourcesFor(tables, edges, decisions);
  const outside = allWrites.filter(e => !e.from || !e.to || e.resolution !== 'resolved');
  const diagnostics = sorted(cross.map(diagnostic));
  const findings = join(directory, 'findings.json');
  if (existsSync(findings)) {
    const report = JSON.parse(read('findings.json'));
    assert.equal(report.revision, revision);
    assert.deepEqual(report.findings.filter(r => r.id === 'ARCH-005').map(r => r.fingerprint).sort(), diagnostics);
  }
  const cycles = graph(sites.map(e => ({ source: e.from, target: e.to, type: 'write',
    resolution: e.resolution, location: e.location }))).cycles;
  const summary = {
    revision, fingerprints, tables: rows.length, migrations: migrations.length, foreignKeys: model.length,
    cascades: model.filter(r => r.deleteBehavior === 'Cascade').map(r => r.id),
    crossOwnerKeys: classified.length, tenantKeys: classified.filter(r => r.tenantKey).length,
    roles: counts(classified, 'role'), strategies: counts(classified, 'recommendation'),
    deleteActions: counts(classified, 'deleteBehavior'), catalog, crossOwnerSites: cross.length,
    nonSeed: sites.length, stagingWithoutOwnerOrResolution: outside.length, writeCategories: counts(decisions, 'category'),
    nonSeedTables: sorted(sites.map(e => e.table)).length, diagnostics: diagnostics.length,
    diagnosticsCompared: existsSync(findings), nonSeedDiagnostics: sorted(sites.map(diagnostic)).length, cycles,
    sensitivity: sensitivity(resources, model, decisions),
  };
  mkdirSync(output, {recursive: true});
  for (const [name, data] of Object.entries({
    'foreign-key-classification': classified, 'cross-owner-write-classification': decisions,
    'persistent-resource-ownership': resources, 'data-summary': summary,
    'persistence-reconciliation': { migrationSources, outside, keyIds: model.map(f => f.id),
      staging: cross.map(e => ({ id: writeId(e), diagnostic: diagnostic(e), seed: e.source.endsWith('Seed.cs') })) },
  })) writeFileSync(join(output, name + '.json'), JSON.stringify(data, null, 2) + '\n');
  return summary;
}

if (import.meta.main) console.log(JSON.stringify(qualifyData(...process.argv.slice(2)), null, 2));
