import assert from 'node:assert/strict';
import test from 'node:test';
import { projects, suites, requiredCases, verifyBrowserReceipt, verifyPlaywrightReport } from './basic-ci-evidence.mjs';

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
  const cases = Object.keys(suites).flatMap(suite => verifyPlaywrightReport(suite, report(suite)));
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
