import assert from 'node:assert/strict';
import test from 'node:test';
import { projects, suites, requiredCases, selectSyntheticProject, suitesForProfile, verifyBrowserReceipt, verifyPlaywrightReport } from './basic-ci-evidence.mjs';

function report(suite) {
  return {
    errors: [],
    suites: [{ specs: suites[suite].map(title => ({
      title,
      tests: projects.map(projectName => ({
        projectName, expectedStatus: 'passed', status: 'expected',
        results: [{ status: 'passed', retry: 0 }],
      })),
    })) }],
    stats: { expected: requiredCases(suite).length, skipped: 0, unexpected: 0, flaky: 0 },
  };
}

test('every named basic browser case must execute in both engines', () => {
  const cases = suitesForProfile('basic').flatMap(suite => verifyPlaywrightReport(suite, report(suite)));
  assert.equal(verifyBrowserReceipt({
    schemaVersion: 1, scope: 'AQ_BASIC_BROWSER_SYNTHETIC',
    qualification: 'BOUNDED_PASS', release: 'RELEASE_NO_GO', cases,
  }), 16);
});
test('rejects missing, duplicate, skipped, failed and retried cases', () => {
  for (const change of [
    r => r.suites[0].specs.pop(),
    r => r.suites[0].specs[0].tests.pop(),
    r => r.suites[0].specs[0].tests.push(r.suites[0].specs[0].tests[0]),
    r => { r.suites[0].specs[0].tests[0].results[0].status = 'skipped'; },
    r => { r.suites[0].specs[0].tests[0].results[0].status = 'failed'; },
    r => { r.suites[0].specs[0].tests[0].results[0].retry = 1; },
    r => { r.suites[0].specs[0].tests[0].expectedStatus = 'failed'; },
    r => { r.errors.push({ message: 'synthetic runner error' }); },
    r => { r.stats.flaky = 1; },
  ]) {
    const r = report('public');
    change(r);
    assert.throws(() => verifyPlaywrightReport('public', r));
  }
});
test('rejects receipt lacking a complete suite even if labeled pass', () => {
  assert.throws(() => verifyBrowserReceipt({
    schemaVersion: 1, scope: 'AQ_BASIC_BROWSER_SYNTHETIC',
    qualification: 'BOUNDED_PASS', release: 'RELEASE_NO_GO', cases: requiredCases('public'),
  }));
});

test('uses the actual project title and workspace identity from ProjectResponse', () => {
  const workspace = '00000000-0000-4000-8000-000000000001';
  const project = { id: '00000000-0000-4000-8000-000000000002', workspaceId: workspace, title: 'Browser Smoke Project' };
  const other = { ...project, id: '00000000-0000-4000-8000-000000000003', workspaceId: '00000000-0000-4000-8000-000000000004' };
  assert.equal(selectSyntheticProject([other, project], workspace), project.id);
  assert.throws(() => selectSyntheticProject([other], workspace));
  assert.throws(() => selectSyntheticProject([project, project], workspace));
  assert.throws(() => selectSyntheticProject([{ ...project, title: undefined, name: project.title }], workspace));
  assert.throws(() => selectSyntheticProject([{ ...project, id: 'invalid' }], workspace));
});

test('requires the distinct cross-Tenant case in both engines and rejects basic evidence substitution', () => {
  const cases = verifyPlaywrightReport('cross-tenant', report('cross-tenant'));
  const receipt = { schemaVersion: 1, scope: 'AQ_CROSS_TENANT_BROWSER_SYNTHETIC',
    qualification: 'BOUNDED_PASS', release: 'RELEASE_NO_GO', cases };
  assert.equal(verifyBrowserReceipt(receipt, 'cross-tenant'), 2);
  assert.throws(() => verifyBrowserReceipt(receipt, 'basic'));
  assert.throws(() => verifyBrowserReceipt({ ...receipt, cases: requiredCases('public') }, 'cross-tenant'));
  assert.throws(() => verifyBrowserReceipt({ ...receipt, cases: cases.slice(0, 1) }, 'cross-tenant'));
  assert.throws(() => suitesForProfile('unknown'));
});
