import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

export function angularRoster(report, root) {
  if (report.success !== true || !Array.isArray(report.testResults) || report.testResults.length === 0) {
    throw new Error('Expected a complete, successful Angular JSON report.');
  }
  const files = new Set();
  const identities = [];
  for (const suite of report.testResults) {
    if (typeof suite.name !== 'string' || !isAbsolute(suite.name) || suite.status !== 'passed' ||
        !Array.isArray(suite.assertionResults) || suite.assertionResults.length === 0) {
      throw new Error('Invalid Angular test file result.');
    }
    const path = relative(root, suite.name).split(sep).join('/');
    if (!path || path === '..' || path.startsWith('../') || isAbsolute(path) || files.has(path)) {
      throw new Error('Out-of-workspace or duplicate Angular test file.');
    }
    files.add(path);
    for (const test of suite.assertionResults) {
      if (test.status !== 'passed' || typeof test.fullName !== 'string' || !test.fullName.trim()) {
        throw new Error('Missing or non-passing Angular test case.');
      }
      identities.push(JSON.stringify([path, test.fullName]));
    }
  }
  if (report.numTotalTests !== identities.length || report.numPassedTests !== identities.length) {
    throw new Error('Angular test counts do not reconcile with the case roster.');
  }
  identities.sort();
  return { files: files.size, tests: identities.length, identities };
}

export function compareAngularRosters(plain, instrumented, root) {
  const before = angularRoster(plain, root);
  const after = angularRoster(instrumented, root);
  const roster = JSON.stringify(before.identities);
  if (roster !== JSON.stringify(after.identities)) {
    throw new Error('Plain and coverage Angular test identities differ.');
  }
  return {
    files: before.files,
    tests: before.tests,
    rosterSha256: createHash('sha256').update(roster).digest('hex'),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [root, plain, instrumented] = process.argv.slice(2);
  if (!root || !plain || !instrumented) {
    throw new Error('Expected workspace root, plain report and coverage report.');
  }
  const reports = [plain, instrumented].map(path => JSON.parse(readFileSync(path, 'utf8')));
  console.log(JSON.stringify(compareAngularRosters(...reports, root)));
}
