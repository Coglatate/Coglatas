import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const projects = ['chromium-desktop', 'chromium-mobile'];

function collect(report, workers) {
  if (report.config?.workers !== workers || !Array.isArray(report.errors) || report.errors.length !== 0 ||
      !Number.isFinite(report.stats?.duration) || report.stats.duration <= 0) {
    throw new Error(`Expected a completed ${workers}-worker report without global errors.`);
  }
  const counts = Object.fromEntries(projects.map(name => [name, { expected: 0, skipped: 0 }]));
  const outcomes = new Map();
  function visit(suite) {
    for (const spec of suite.specs) {
      for (const test of spec.tests) {
        const project = test.projectName;
        const key = JSON.stringify([project, spec.id]);
        if (!Object.hasOwn(counts, project) || typeof spec.id !== 'string' || !spec.id || outcomes.has(key)) {
          throw new Error('Unexpected project, missing test ID, or duplicate test identity.');
        }
        const [result] = test.results;
        const passed = test.status === 'expected' && test.expectedStatus === 'passed' &&
          test.results.length === 1 && result.retry === 0 && result.status === 'passed';
        const skipped = test.status === 'skipped' && test.expectedStatus === 'skipped' &&
          (test.results.length === 0 || (test.results.length === 1 && result.retry === 0 && result.status === 'skipped'));
        if (!passed && !skipped) throw new Error(`Unexpected outcome or retry in ${project}.`);
        outcomes.set(key, test.status);
        counts[project][test.status]++;
      }
    }
    for (const child of suite.suites ?? []) visit(child);
  }
  for (const suite of report.suites) visit(suite);
  if (projects.some(project => counts[project].expected === 0)) {
    throw new Error('Each browser project must contain executed passing tests.');
  }
  for (const status of ['expected', 'skipped']) {
    const total = projects.reduce((sum, project) => sum + counts[project][status], 0);
    if (report.stats[status] !== total) throw new Error(`Report totals disagree for ${status} outcomes.`);
  }
  if (report.stats.flaky !== 0 || report.stats.unexpected !== 0) throw new Error('Report contains flaky or failing tests.');
  return { counts, outcomes };
}

export function comparePlaywrightWorkerRuns(control, trial) {
  const one = collect(control, 1);
  const two = collect(trial, 2);
  if (one.outcomes.size !== two.outcomes.size ||
      [...one.outcomes].some(([key, outcome]) => two.outcomes.get(key) !== outcome)) {
    throw new Error('The browser roster or per-test outcomes changed.');
  }
  return {
    projects: one.counts,
    oneWorkerMilliseconds: control.stats.duration,
    twoWorkerMilliseconds: trial.stats.duration,
    savedMilliseconds: control.stats.duration - trial.stats.duration,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 4) throw new Error('Supply one-worker and two-worker Playwright JSON reports.');
  const [control, trial] = process.argv.slice(2).map(file => JSON.parse(readFileSync(file, 'utf8')));
  console.log(JSON.stringify(comparePlaywrightWorkerRuns(control, trial), null, 2));
}
