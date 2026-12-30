import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyKey, compareCatalog, validateKeys, validateWrites } from '../../tools/architecture/phase3/data.mjs';
import { writePolicy } from '../../tools/architecture/phase3/write-policies.mjs';

const fk = {
  table: 'security_evaluation_runs', principal: 'projects', from: 'projectide', to: 'project',
  columns: ['ProjectId','TenantId'], principalKey: ['Id','TenantId'],
  properties: ['ProjectId','TenantId'], targetProperties: ['Id','TenantId'],
  nullable: [false,false], deleteBehavior: 'Restrict', cardinality: 'many-to-one',
};

test('a tenant-aligned composite relationship is preserved, with independent authority still required', () => {
  const policy = classifyKey(fk);
  assert.equal(policy.role, 'TENANT_ISOLATION');
  assert.equal(policy.recommendation, 'KEEP_WITH_EXPLICIT_CONTRACT');
  assert.equal(classifyKey({ ...fk, principalKey: ['TenantId','Id'] }).tenantKey, false);
  assert.equal(classifyKey({ ...fk, columns: ['ProjectId'], principalKey: ['Id'] }).tenantKey, false);
  assert.throws(() => classifyKey({ ...fk, from: null }), /Incomplete/);
  assert.throws(() => classifyKey({ ...fk, deleteBehavior: 'Drop' }), /Unknown delete/);
  assert.throws(() => classifyKey({ ...fk, principal: 'unreviewed', columns: ['X'], principalKey: ['Id'] }), /Unreviewed/);
});

test('classification detects missing, duplicate, relabeled and silently changed keys', () => {
  const row = { ...fk, ...classifyKey(fk) };
  validateKeys([fk], [row]);
  for (const invalid of [[], [row,row], [{ ...row, to: 'host' }], [{ ...row, role: 'AUDIT_REFERENCE' }],
    [{ ...row, recommendation: 'REMOVE' }], [{ ...row, nullable: [false,true] }]]) {
    assert.throws(() => validateKeys([fk], invalid));
  }
});

test('catalog comparison retains extras and catches order, nullability and deletion drift', () => {
  const other = { ...fk, table: 'another' };
  assert.equal(compareCatalog([fk,other], [other,fk]).status, 'MATCH');
  for (const mutation of [{ nullable: [true,false] }, { deleteBehavior: 'Cascade' }]) {
    const report = compareCatalog([fk], [{ ...fk, ...mutation }]);
    assert.equal(report.status, 'DRIFT_REVIEW');
    assert.equal(report.changed.length, 1);
  }
  const ordered = compareCatalog([fk], [{ ...fk, columns: fk.columns.toReversed() }]);
  assert.equal(ordered.missing.length, 1);
  assert.equal(ordered.extra.length, 1);
  assert.throws(() => compareCatalog([fk], [fk,fk]), /Ambiguous/);
  assert.throws(() => compareCatalog([fk], [{ ...fk, nullable: ['false',false] }]));
});

const site = {
  location: 'src/Coglatas.Infrastructure/Persistence/ProjectActivationWorkflowStore.cs:33',
  evidence: 'Coglatas.Domain.Entities.TaskWorkflowDefinition.Add', table: 'task_workflow_definitions',
  from: 'project', to: 'task',
};
const row = { ...site, ...writePolicy(site.location), approved: false,
  id: [site.location, site.evidence, site.table, site.from, site.to].join('|') };

test('activation may coordinate Task staging without granting the caller write authority', () => {
  assert.equal(row.category, 'VALID_TRANSACTION_COORDINATION');
  validateWrites([site], [row]);
  assert.throws(() => validateWrites([site], [{ ...row, approved: true }]), /cannot grant/);
  assert.throws(() => validateWrites([site], [{ ...row, category: 'UNAUTHORIZED_DIRECT_WRITE' }]), /Unauthorized/);
  assert.throws(() => validateWrites([site], [{ ...row, category: 'VALID_AUDIT_WRITE' }]), /Decision mismatch/);
});

test('write validation rejects missing, duplicate, stale and new sites', () => {
  assert.throws(() => validateWrites([site], []), /coverage/);
  assert.throws(() => validateWrites([site,site], [row,row]), /Duplicate/);
  assert.throws(() => validateWrites([site], [{ ...row, table: 'projects' }]), /identity/);
  assert.throws(() => writePolicy('UnreviewedRepository.cs:33'), /Unreviewed/);
  assert.throws(() => writePolicy('StudentRecordExportGrantRepository.cs:17'), /Unreviewed/);
  assert.equal(writePolicy('StudentRecordExportGrantRepository.cs:90').category, 'UNRESOLVED');
});

test('two distinct Forms audit writes retain individual records despite one diagnostic', () => {
  const expiry = writePolicy('EfAqPublicSurveyStore.cs:212');
  const receipt = writePolicy('EfAqPublicSurveyStore.cs:523');
  assert.equal(expiry.category, 'VALID_AUDIT_WRITE');
  assert.equal(receipt.category, expiry.category);
  assert.notEqual(expiry.method, receipt.method);
});
