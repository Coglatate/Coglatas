import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism, arch, cpus, platform, release, totalmem } from 'node:os';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const scenarioNames = ['myTasks', 'kanban', 'gantt'];
const metricNames = ['readyMs', 'tabInteractionMs', 'scrollMs', 'children', 'jsHeapBytes'];
const schemaVersion = 1;
const setupTimeout = 15_000;
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx' });
const sha256 = (url) => createHash('sha256').update(readFileSync(url)).digest('hex');
const exactSha = (value) => /^[0-9a-f]{40}$/.test(value);

export function localOrigin(value) {
  const url = new URL(value);
  assert.match(value, /^http:\/\/(?:127\.0\.0\.1|\[::1\]):[1-9]\d*\/?$/,
    'Use an explicit-port loopback HTTP origin');
  assert.equal(url.origin, value.replace(/\/$/, ''), 'Use a canonical loopback origin');
  return url.origin;
}

function readSettings(configPath) {
  const config = readJson(configPath);
  const endpoint = localOrigin(config.endpoint);
  assert.ok(exactSha(config.revision), 'Provide the full source revision');
  for (const key of ['frontendRevisionFile', 'backendRevisionFile']) {
    assert.equal(typeof config[key], 'string', `Provide ${key}`);
    const receipt = readFileSync(resolve(dirname(configPath), config[key]), 'utf8').trim();
    assert.equal(receipt === config.revision, true, `${key} does not match the requested revision`);
  }
  assert.match(config.fixtureId, /^[a-z0-9][a-z0-9.-]{2,79}$/, 'Provide a stable synthetic fixture identifier');
  assert.match(config.fixtureSha256, /^[0-9a-f]{64}$/, 'Provide the fixture recipe or manifest SHA-256');
  assert.match(config.postgresqlVersion, /^\d+\.\d+(?:\.\d+)?$/, 'Provide the measured PostgreSQL version');
  assert.match(config.email, /^[^\s@]+@[^\s@]+\.test$/i, 'Use only a synthetic .test account');
  for (const key of ['kanbanProjectTitle', 'ganttProjectTitle']) {
    assert.equal(typeof config[key], 'string', `Provide ${key}`);
    assert.ok(config[key].length > 0, `Provide ${key}`);
  }
  assert.ok(Number.isInteger(config.samples) && config.samples >= 5 && config.samples <= 30,
    'Provide five to thirty measured samples per scenario');
  assert.ok(Number.isInteger(config.viewport?.width) && config.viewport.width >= 320 && config.viewport.width <= 2880,
    'Provide a viewport width from 320 to 2880');
  assert.ok(Number.isInteger(config.viewport?.height) && config.viewport.height >= 320 && config.viewport.height <= 2160,
    'Provide a viewport height from 320 to 2160');
  return { ...config, endpoint };
}

async function getJson(request, path) {
  const response = await request.get(path, { maxRedirects: 0, timeout: setupTimeout });
  assert.equal(response.status(), 200, 'Expected authenticated fixture data');
  return response.json();
}

async function logIn(context, page, email, password) {
  await page.goto('/app/login');
  await page.getByTestId('login-email').fill(email);
  await page.getByTestId('login-password').fill(password);
  await Promise.all([page.waitForURL('**/app/workspaces'), page.getByTestId('login-submit').click()]);
  assert.equal((await getJson(context.request, '/api/auth/me')).email === email, true,
    'The current session must be the synthetic fixture actor');
}

async function readScenarioFixture(request, scenario, config) {
  if (scenario === 'myTasks') {
    const tasks = await getJson(request, '/api/me/tasks');
    return { route: '/app/tasks', counts: { pageItems: tasks.items.length, totalItems: tasks.totalCount } };
  }
  const title = scenario === 'kanban' ? config.kanbanProjectTitle : config.ganttProjectTitle;
  const { items } = await getJson(request, '/api/projects?pageSize=100');
  const matches = items.filter((project) => project.title === title);
  assert.equal(matches.length, 1, 'Expected one synthetic Project in the fixture');
  const { id } = matches[0];
  assert.match(id, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
  const data = await getJson(request, `/api/projects/${id}/${scenario}`);
  const counts = scenario === 'kanban'
    ? { cards: data.cards.length, columns: data.columns.length }
    : { scheduled: data.scheduledItems.length, unscheduled: data.unscheduledItems.length,
      milestones: data.milestones.length, dependencies: data.dependencies.length };
  assert.ok(Object.values(counts).some((count) => count > 0), 'The synthetic planning view is empty');
  return { route: `/app/projects/${id}`, counts };
}

async function measureScroll(locator) {
  return locator.evaluate(async (root) => {
    let element = root;
    while (element && !(element.scrollHeight > element.clientHeight && /auto|scroll/.test(getComputedStyle(element).overflowY))) {
      element = element.parentElement;
    }
    element ??= document.scrollingElement;
    if (!element || element.scrollHeight <= element.clientHeight) return null;
    const before = element.scrollTop;
    const distance = Math.min(300, element.scrollHeight - element.clientHeight);
    const target = before >= distance ? before - distance : distance;
    const start = performance.now();
    element.scrollTo({ top: target, behavior: 'instant' });
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    if (element.scrollTop === before) throw new Error('The scroll position did not change');
    return performance.now() - start;
  });
}

async function measure(page, scenario, route) {
  const selectors = {
    myTasks: '[data-testid="my-tasks-results"][aria-busy="false"]',
    kanban: '[data-testid="coglatas-kanban-board"]',
    gantt: '[data-testid="coglatas-gantt-projection"]',
  };
  const ready = page.locator(selectors[scenario]);
  const start = performance.now();
  await page.goto(route, { waitUntil: 'domcontentloaded' });
  let tabStart = null;
  if (scenario !== 'myTasks') {
    const tab = page.getByRole('tab', { name: scenario === 'kanban' ? 'Tasks' : 'Schedule', exact: true });
    await tab.waitFor({ state: 'visible' });
    tabStart = performance.now();
    await tab.click();
  }
  await ready.waitFor({ state: 'visible' });
  const end = performance.now();
  const children = await ready.locator('*').count();
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Performance.enable');
    const { metrics } = await cdp.send('Performance.getMetrics');
    const jsHeapBytes = metrics.find(({ name }) => name === 'JSHeapUsedSize')?.value;
    assert.ok(Number.isFinite(jsHeapBytes), 'Chromium did not report the JS heap size');
    return {
      readyMs: end - start,
      tabInteractionMs: tabStart === null ? null : end - tabStart,
      scrollMs: await measureScroll(ready),
      children,
      jsHeapBytes,
    };
  } finally {
    await cdp.detach();
  }
}

async function captureSample(browser, config, password, scenario, iteration) {
  const context = await browser.newContext({ baseURL: config.endpoint,
    viewport: { width: config.viewport.width, height: config.viewport.height }, locale: 'en-US',
    timezoneId: 'UTC', serviceWorkers: 'block' });
  let stage = 'target-preflight';
  let blockedRequests = 0;
  try {
    await context.route('**/*', (route) => {
      if (new URL(route.request().url()).origin === config.endpoint) return route.continue();
      blockedRequests += 1;
      return route.abort();
    });
    await context.routeWebSocket(/.*/, (route) => {
      if (new URL(route.url()).origin === config.endpoint.replace(/^http:/, 'ws:')) {
        route.connectToServer();
        return;
      }
      blockedRequests += 1;
      return route.close();
    });
    assert.equal((await context.request.get('/health/ready', { maxRedirects: 0, timeout: setupTimeout })).status(), 200);
    const page = await context.newPage();
    page.setDefaultTimeout(setupTimeout);
    page.setDefaultNavigationTimeout(setupTimeout);
    let pageErrors = 0;
    page.on('pageerror', () => { pageErrors += 1; });
    await context.addInitScript(() => localStorage.setItem('coglatas.locale', 'en'));
    stage = 'authentication';
    await logIn(context, page, config.email, password);
    stage = 'fixture-read';
    const { route, counts } = await readScenarioFixture(context.request, scenario, config);
    assert.ok(validCounts(counts), 'The fixture did not report complete workload counts');
    stage = 'measurement';
    const metrics = await measure(page, scenario, route);
    if (pageErrors || blockedRequests) return { iteration, status: 'failed', stage, counts, metrics, pageErrors, blockedRequests };
    return { iteration, status: 'passed', counts, metrics };
  } catch (error) {
    // Browser errors may include DOM text, URLs, selectors or input values.
    return { iteration, status: 'failed', stage, timeout: error?.name === 'TimeoutError', blockedRequests };
  } finally {
    await context.close();
  }
}

async function capture(configPath, outputPath) {
  const config = readSettings(configPath);
  const password = process.env.COGLATAS_BROWSER_PERFORMANCE_PASSWORD;
  assert.ok(password, 'Set COGLATAS_BROWSER_PERFORMANCE_PASSWORD for the synthetic fixture');
  const { chromium } = await import('@playwright/test');
  const output = {
    schemaVersion, sampleId: randomUUID(), capturedAtUtc: new Date().toISOString(), revision: config.revision,
    compatibility: {
      implementation: sha256(new URL(import.meta.url)), fixtureId: config.fixtureId, fixtureSha256: config.fixtureSha256,
      scenarioInputSha256: createHash('sha256').update(JSON.stringify([
        config.email, config.kanbanProjectTitle, config.ganttProjectTitle,
      ])).digest('hex'),
      playwrightVersion: readJson(new URL('../../node_modules/@playwright/test/package.json', import.meta.url)).version,
      postgresqlVersion: config.postgresqlVersion, browser: chromium.name(), browserVersion: null,
      nodeVersion: process.version, platform: platform(), release: release(), architecture: arch(),
      cpuModel: cpus()[0]?.model ?? null, logicalCpus: availableParallelism(), memoryBytes: totalmem(),
      viewport: { width: config.viewport.width, height: config.viewport.height },
      locale: 'en-US', timezone: 'UTC', cache: 'fresh-context-intercepted', sampleCount: config.samples,
    },
    target: config.endpoint,
    outcomes: {},
  };
  let browser;
  try {
    browser = await chromium.launch();
    output.compatibility.browserVersion = browser.version();
    for (const scenario of scenarioNames) {
      const outcomes = output.outcomes[scenario] = { warmup: null, attempts: [] };
      outcomes.warmup = await captureSample(browser, config, password, scenario, 0);
      for (let iteration = 1; iteration <= config.samples; iteration += 1) {
        outcomes.attempts.push(await captureSample(browser, config, password, scenario, iteration));
      }
    }
  } finally {
    try { await browser?.close(); } finally { writeJson(outputPath, output); }
  }
  return !Object.values(output.outcomes).every(({ warmup, attempts }) =>
    warmup.status === 'passed' && attempts.every(({ status }) => status === 'passed'));
}

function statistics(values) {
  const ordered = [...values].sort((left, right) => left - right);
  const percentile = (p) => ordered[Math.ceil(p * ordered.length) - 1];
  const average = values.reduce((sum, value) => sum + value, 0) / values.length;
  const standardDeviation = Math.sqrt(values.reduce((sum, value) => sum + (value - average) ** 2, 0) / values.length);
  return { p50: percentile(0.5), p95: percentile(0.95), min: ordered[0], max: ordered.at(-1), standardDeviation };
}

function validCounts(counts) {
  return Object.keys(counts).length > 0 &&
    Object.values(counts).every((value) => Number.isInteger(value) && value >= 0);
}

function verifiedSamples(run, scenario) {
  const { sampleCount } = run.compatibility;
  const { warmup, attempts } = run.outcomes[scenario];
  assert.ok(Number.isInteger(sampleCount) && sampleCount >= 5 && sampleCount <= 30, 'Invalid measured sample count');
  assert.equal(warmup.status, 'passed', `${scenario} must have a successful warm-up`);
  assert.equal(warmup.iteration, 0, `${scenario} warm-up index is invalid`);
  assert.equal(attempts.length, sampleCount, `${scenario} is incomplete`);
  for (const [index, attempt] of attempts.entries()) {
    assert.equal(attempt.iteration, index + 1, `${scenario} sample order is invalid`);
    assert.equal(attempt.status, 'passed', `${scenario} contains a failed sample`);
    assert.ok(validCounts(attempt.counts), `${scenario} workload counts are invalid`);
    assert.deepEqual(attempt.counts, warmup.counts, `${scenario} fixture changed during measurement`);
    for (const metric of metricNames) {
      const value = attempt.metrics[metric];
      const optional = metric === 'scrollMs' || (scenario === 'myTasks' && metric === 'tabInteractionMs');
      assert.ok((value === null && optional) || (Number.isFinite(value) && value >= 0), `${scenario} ${metric} is invalid`);
    }
  }
  return attempts;
}

export function compareCaptures(baseline, candidate) {
  for (const run of [baseline, candidate]) {
    assert.equal(run.schemaVersion, schemaVersion, 'Comparison requires browser-pair capture format');
    assert.ok(exactSha(run.revision), 'Invalid source revision');
    assert.ok(typeof run.sampleId === 'string' && run.sampleId.length > 0, 'Missing capture identity');
  }
  assert.notEqual(baseline.sampleId, candidate.sampleId, 'Use two independently recorded captures');
  assert.deepEqual(candidate.compatibility, baseline.compatibility, 'Incompatible collector, fixture, browser, or runner settings');
  const scenarioComparisons = {};
  for (const scenario of scenarioNames) {
    const before = verifiedSamples(baseline, scenario);
    const after = verifiedSamples(candidate, scenario);
    assert.deepEqual(after[0].counts, before[0].counts, `${scenario} fixture cardinality does not match`);
    const metrics = {};
    for (const metric of metricNames) {
      const left = before.map((attempt) => attempt.metrics[metric]);
      const right = after.map((attempt) => attempt.metrics[metric]);
      if ([...left, ...right].every((sample) => sample === null)) {
        metrics[metric] = { status: 'not-applicable' };
        continue;
      }
      assert.ok([...left, ...right].every(Number.isFinite), `${scenario} ${metric} applicability differs`);
      metrics[metric] = { baseline: statistics(left), candidate: statistics(right),
        delta: statistics(right.map((value, index) => value - left[index])) };
    }
    scenarioComparisons[scenario] = { measuredPerArm: before.length, fixtureCounts: before[0].counts, metrics };
  }
  return {
    schemaVersion, purpose: 'diagnostic-only',
    baseline: { revision: baseline.revision, sampleId: baseline.sampleId },
    candidate: { revision: candidate.revision, sampleId: candidate.sampleId },
    scenarioComparisons,
  };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [mode, first, second, output, ...extra] = process.argv.slice(2);
    if (mode === 'capture' && first && second && !output) {
      process.exitCode = Number(await capture(first, second));
    } else if (mode === 'compare' && first && second && output && !extra.length) {
      writeJson(output, compareCaptures(readJson(first), readJson(second)));
    } else {
      throw new Error('Usage: browser-pair.mjs capture <config.json> <raw.json> or compare <baseline.json> <candidate.json> <comparison.json>');
    }
  } catch (error) {
    // Assertion details can contain supplied fixture settings or file paths.
    console.error(error instanceof assert.AssertionError ? error.message : 'Browser evidence command failed');
    process.exitCode = 1;
  }
}
