import assert from 'node:assert/strict';

export const projects = Object.freeze(['chromium-mobile-viewport', 'webkit-mobile-viewport']);
export const suites = Object.freeze({
  authoring: Object.freeze([
    'renders pinned public sections and distributes the authorized target QR',
    'authors and publishes all seven Workspace survey question types',
    'selects a published Workspace template and opens an independent draft',
    'creates independent Workspace drafts from the standard template version',
  ]),
  public: Object.freeze([
    'guest program and direct survey resolve to the same form and commit an answer',
    'guest keeps an unconfirmed answer safe when replay succeeds',
    'guest keeps an unconfirmed answer safe when replay expires',
  ]),
  protected: Object.freeze([
    'feedback clears an old answer and rereads the current visibility on reconnect',
  ]),
  'cross-tenant': Object.freeze([
    'authors and publishes a generic survey and Event common survey through the shared editor',
  ]),
});

export const profiles = Object.freeze({
  basic: Object.freeze(['authoring', 'public', 'protected']),
  'cross-tenant': Object.freeze(['cross-tenant']),
});

export function suitesForProfile(profile) {
  assert.ok(Object.hasOwn(profiles, profile), 'Unknown AQ browser profile');
  return profiles[profile];
}

export function scopeForProfile(profile) {
  suitesForProfile(profile);
  return profile === 'basic' ? 'AQ_BASIC_BROWSER_SYNTHETIC' : 'AQ_CROSS_TENANT_BROWSER_SYNTHETIC';
}

export function requiredCases(suite) {
  assert.ok(Object.hasOwn(suites, suite), 'Unknown basic AQ suite');
  return suites[suite].flatMap(title => projects.map(project => ({ suite, title, project })));
}

export function verifyPlaywrightReport(suite, report) {
  assert.ok(Array.isArray(report.errors) && report.errors.length === 0, 'Unexpected runner errors');
  const expected = requiredCases(suite);
  const seen = [];
  function walk(group) {
    for (const spec of group.specs ?? []) {
      for (const test of spec.tests ?? []) {
        assert.equal(test.expectedStatus, 'passed', 'Unexpected test expectation');
        assert.equal(test.status, 'expected', 'Unexpected test disposition');
        assert.equal(test.results.length, 1, 'Missing execution or retry');
        assert.equal(test.results[0].status, 'passed', 'Nonpassing browser execution');
        assert.equal(test.results[0].retry, 0, 'Browser retry is not acceptance evidence');
        seen.push({ suite, title: spec.title, project: test.projectName });
      }
    }
    for (const child of group.suites ?? []) walk(child);
  }
  for (const group of report.suites ?? []) walk(group);
  const keys = cases => cases.map(x => JSON.stringify(x)).sort();
  assert.deepEqual(keys(seen), keys(expected), 'Selected cases are missing, duplicated, or unexpected');
  assert.equal(report.stats.expected, expected.length);
  for (const key of ['skipped', 'unexpected', 'flaky']) assert.equal(report.stats[key], 0);
  return expected;
}

export function verifyBrowserReceipt(receipt, profile = 'basic') {
  assert.equal(receipt.schemaVersion, 1);
  assert.equal(receipt.scope, scopeForProfile(profile));
  assert.equal(receipt.qualification, 'BOUNDED_PASS');
  assert.equal(receipt.release, 'RELEASE_NO_GO');
  assert.deepEqual(receipt.cases, suitesForProfile(profile).flatMap(requiredCases));
  return receipt.cases.length;
}

export function selectSyntheticProject(projects, workspaceId, title = 'Browser Smoke Project') {
  assert.ok(Array.isArray(projects), 'Unexpected project list contract');
  const matching = projects.filter(project => project.title === title
    && project.workspaceId === workspaceId);
  assert.equal(matching.length, 1, 'Expected exactly one scoped synthetic project');
  assert.match(matching[0].id, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i);
  return matching[0].id;
}
