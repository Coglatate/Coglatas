import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium, expect, firefox, webkit } from '../../Coglatas/node_modules/@playwright/test/index.mjs';
import { tracePostLoginWorkspace } from './post-login-workspace-trace.mjs';

const [configPath, receiptPath] = process.argv.slice(2);
assert.ok(configPath && receiptPath, 'Usage: node app-shell-real-acceptance.mjs <config.json> <receipt.json>');
assert.equal(process.env.COGLATAS_SHELL_DISPOSABLE, '1');
const config = JSON.parse(readFileSync(configPath, 'utf8'));
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const digest = /^[a-f0-9]{64}$/;
const revision = /^[a-f0-9]{40}$/;
const syntheticEmail = /^shell-3734-[a-z0-9-]+@example\.test$/;
const maintainedActors = {
  DUAL: 'security-alpha-member@example.test',
  DENIED: 'security-alpha-restricted@example.test',
  EXPIRY: 'security-alpha-owner@example.test',
};
assert.match(config.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
assert.match(config.database, /^coglatas_shell_3734_[a-f0-9]{10}$/);
assert.match(config.tenantCookieName, /^[A-Za-z0-9_-]+$/);
assert.match(config.postgresqlVersion, /^\d+\.\d+(?:\.\d+)?$/);
assert.match(config.backend.sha, revision);
assert.match(config.backend.assemblyHash, digest);
assert.equal(readFileSync(config.backend.marker, 'utf8').trim(), config.backend.sha);
assert.equal(createHash('sha256').update(readFileSync(config.backend.assembly)).digest('hex'), config.backend.assemblyHash);
const producer = JSON.parse(readFileSync(config.frontendManifest, 'utf8'));
assert.match(producer.headSha, revision);
assert.match(producer.tree, revision);
assert.match(producer.indexHash, digest);
const localExact = producer.provenance === 'local-exact';
if (localExact) assert.match(producer.inventoryHash, digest);
else {
  assert.match(producer.mergeSha, revision);
  assert.match(producer.archiveHash, digest);
}
const index = readFileSync(resolve(producer.artifact, 'index.html'));
assert.equal(createHash('sha256').update(index).digest('hex'), producer.indexHash);
for (const tenant of [config.alpha, config.beta]) {
  assert.match(tenant.id, uuid);
  assert.match(tenant.slug, /^[a-z0-9-]+$/);
  assert.ok(Array.isArray(tenant.workspaceIds) && tenant.workspaceIds.length > 0);
  for (const id of tenant.workspaceIds) assert.match(id, uuid);
}
assert.notEqual(config.alpha.id, config.beta.id);
assert.equal(config.alpha.workspaceIds.length, 2);
assert.equal(config.beta.workspaceIds.length, 1);
assert.equal(new Set([...config.alpha.workspaceIds, ...config.beta.workspaceIds]).size, 3);
assert.match(config.alphaConversationId, uuid);
assert.match(config.alphaConversationHeading, /^(?:Shell 3734 [A-Za-z0-9 -]+|SEC02 ALPHA PRIVATE CONVERSATION CANARY)$/);
assert.match(config.alphaProjectId, uuid);
assert.match(config.alphaTaskId, uuid);
assert.match(config.alphaTaskHeading, /^(?:Shell 3734 [A-Za-z0-9 -]+|SEC02 ALPHA PRIVATE TASK CANARY)$/);

function identity(key) {
  const email = process.env[`COGLATAS_SHELL_${key}_EMAIL`];
  const password = process.env[`COGLATAS_SHELL_${key}_PASSWORD`];
  assert.ok(email === maintainedActors[key] || syntheticEmail.test(email ?? ''), 'A known synthetic fixture actor is required.');
  assert.ok(password);
  return { email, password };
}

const dualMember = identity('DUAL');
const deniedMember = identity('DENIED');
const expirySubject = identity('EXPIRY');
assert.equal(new Set([dualMember.email, deniedMember.email, expirySubject.email]).size, 3);
assert.ok(expirySubject.email === maintainedActors.EXPIRY || /^shell-3734-expiry-[a-z0-9-]+@example\.test$/.test(expirySubject.email));
const engine = process.env.COGLATAS_SHELL_ENGINE ?? 'chromium';
const engines = { chromium, firefox, webkit };
assert.ok(Object.hasOwn(engines, engine));
const externalOnly = process.env.COGLATAS_SHELL_EXTERNAL_ONLY === '1';
assert.ok(!externalOnly || engine === 'webkit');
const legacyMode = process.env.COGLATAS_SHELL_LEGACY_NAVIGATION ?? 'Off';
assert.ok(['Off', 'Observe', 'SettleTrackedGets'].includes(legacyMode));
assert.ok(legacyMode === 'Off' || (engine === 'webkit' && externalOnly && config.workspaceChannelPositive === true));
const guardedMode = process.env.COGLATAS_SHELL_GUARDED_WORKSPACE ?? 'Off';
const legacyFocused = process.env.COGLATAS_SHELL_LEGACY_FOCUSED === '1';
const taskHistoryDiagnostic = process.env.COGLATAS_SHELL_TASK_HISTORY_DIAGNOSTIC === '1';
const postLoginWorkspaceDiagnostic = process.env.COGLATAS_SHELL_POST_LOGIN_WORKSPACE_DIAGNOSTIC === '1';
const projectActivePairPlan = process.env.COGLATAS_SHELL_PROJECT_ACTIVE_PAIR_PLAN;
const projectOverviewPagePair = process.env.COGLATAS_SHELL_PROJECT_OVERVIEW_PAGE_PAIR === '1';
assert.ok(['Off', 'Observe', 'SettleTrackedGets'].includes(guardedMode));
assert.ok(guardedMode === 'Off' || (legacyMode === 'Off' && engine === 'webkit' && externalOnly &&
  config.workspaceChannelPositive === true && localExact && producer.headSha === 'be842e8122ef216fec2925910bded4cbaa25b88c'));
assert.ok(!legacyFocused || (legacyMode !== 'Off' && localExact && producer.headSha === 'be842e8122ef216fec2925910bded4cbaa25b88c'));
assert.ok(!postLoginWorkspaceDiagnostic || (engine === 'webkit' && localExact && config.backend.sha === producer.headSha &&
  producer.headSha === '52f5e4ce289a688608eb430212d82b6db05b0d9b'));
assert.ok(!projectActivePairPlan || (engine === 'chromium' && localExact && config.backend.sha === producer.headSha &&
  producer.headSha === 'ac7f50437957af9b1befc3746e11bc9fb0b1f259'));
assert.ok(!projectOverviewPagePair || (!projectActivePairPlan && engine === 'chromium' && localExact &&
  config.backend.sha === producer.headSha && producer.headSha === '47745213438c5f77dd94ccac93fee5a7a111319b'));
const browser = await engines[engine].launch();
const origin = config.origin;
const alphaMain = `/app/workspaces/${config.alpha.workspaceIds[0]}`;
const alphaSecond = `/app/workspaces/${config.alpha.workspaceIds[1]}`;
const betaMain = `/app/workspaces/${config.beta.workspaceIds[0]}`;
const taskRoute = `/app/projects/${config.alphaProjectId}/tasks/${config.alphaTaskId}`;
assert.ok(!taskHistoryDiagnostic || (engine === 'firefox' && localExact && config.workspaceChannelPositive === true &&
  config.backend.sha === producer.headSha && producer.headSha === 'd2531f7782e0ad8ce2fddc4c433fd870b8b3c86e'));
const provisionWorkspaceChannel = config.workspaceChannelPositive === true;
const receipt = { status: 'running', frontend: producer.headSha, frontendTree: producer.tree, backend: config.backend.sha,
  frontendProvenance: localExact ? 'local-exact' : 'hosted-exact', frontendIndexSha256: producer.indexHash,
  browser: browser.version(), engine, postgresqlVersion: config.postgresqlVersion, workspaceChannelPositive: provisionWorkspaceChannel,
  externalOnlyIntercept: externalOnly,
  completed: [], failures: [], observations: {}, pageErrors: [], browserEvents: [], unexpectedOrigins: 0 };
let phase = 'readiness';
let activeCheck = phase;
const navigationTraces = new WeakMap();

function routeClass(path) {
  if (guardedMode !== 'Off' && path === `${betaMain}/files`) return 'guarded-foreign-workspace-document';
  if (guardedMode !== 'Off' && path === '/app/workspaces') return 'workspace-directory';
  if (/^\/api\/notifications(?:\/|$)/u.test(path)) return 'notifications';
  if (path === '/api/conversations') return 'conversation-list';
  if (/^\/api\/conversations\/[^/]+\/messages(?:\/|$)/u.test(path)) return 'conversation-messages';
  if (/^\/api\/conversations\/[^/]+$/u.test(path)) return 'conversation-detail';
  if (path.startsWith('/api/conversations/')) return 'conversation-other';
  if (/^\/api\/(?:projects\/[^/]+\/)?tasks(?:\/|$)/u.test(path)) return 'task';
  if (path === '/api/security/csrf-token') return 'csrf';
  if (/^\/api\/(?:auth|tenants)(?:\/|$)/u.test(path)) return 'session';
  if (/^\/api\/workspaces(?:\/|$)/u.test(path)) return 'workspace';
  if (path === '/hubs/app/negotiate') return 'hub-negotiate';
  if (/^\/hubs\/app(?:\/|$)/u.test(path)) return 'hub-transport';
  if (/^\/app\/workspaces\/[^/]+\/channels\/[^/]+$/u.test(path)) return 'canonical-conversation-document';
  if (/^\/app\/conversations\/[^/]+$/u.test(path)) return 'legacy-conversation-document';
  if (path.startsWith('/api/')) return 'other-api';
  return 'other';
}

function classifyUrl(value) {
  try {
    const url = new URL(value, origin);
    const sameOrigin = url.origin === origin ||
      (url.protocol === 'ws:' && `http://${url.host}` === origin);
    return { route: sameOrigin ? routeClass(url.pathname) : 'external', sameOrigin };
  } catch {
    return { route: 'unknown', sameOrigin: null };
  }
}

async function traceNavigation(page, mode, subject) {
  const result = { mode, events: [], droppedEvents: 0 };
  const guarded = subject === 'guarded-workspace';
  if (guarded) receipt.guardedWorkspaceDiagnostic = result;
  else receipt.legacyNavigationDiagnostic = result;
  const requests = new WeakMap();
  const requestsByUrl = new Map();
  const pendingGets = new Set();
  const documentIds = new Map();
  let documentId = null;
  let latestNavigationId = null;
  let awaitingDocumentStart = false;
  let requestNumber = 0;
  let startedAt = null;
  let record = () => {};
  const cancel = (failure) => /aborted|cancelled|canceled/iu.test(failure ?? '');

  await page.exposeBinding('__shellNavigationLifecycle', ({ frame }, token, kind, persisted, documentMs, error) => {
    if (frame !== page.mainFrame() || !/^[a-f0-9-]{36}$/u.test(token) ||
        !['document-start', 'page-hide', 'page-show', 'document-error', 'document-unhandled-rejection'].includes(kind)) return;
    if (!documentIds.has(token)) documentIds.set(token, documentIds.size + 1);
    const id = documentIds.get(token);
    if (kind === 'document-start' || kind === 'page-show') {
      documentId = id;
      awaitingDocumentStart = false;
    }
    const target = error?.target ? classifyUrl(error.target) : null;
    const matches = legacyFocused && error?.target ? requestsByUrl.get(error.target) ?? [] : [];
    record(kind, {
      documentId: id, persisted: persisted === true, latestNavigationId,
      documentMs: Number.isFinite(documentMs) ? Math.round(documentMs) : null,
      ...(error ? { errorKind: error.xhr === true ? 'XHR load error' : 'other', route: target?.route ?? (error.notifications === true ? 'notifications' : 'other'),
        accessControl: error.accessControl === true } : {}),
      ...(legacyFocused && error ? { sameOrigin: target?.sameOrigin ?? null,
        exactUrlRequestIds: matches.filter(entry => entry.documentAtRequest === id).map(entry => entry.requestId) } : {}),
    });
  });
  await page.addInitScript(({ recordOriginatingError, correlateExactUrl }) => {
    if (self !== top) return;
    const token = globalThis.crypto.randomUUID();
    const emit = (kind, persisted = false, error = null) => {
      // A disappearing document can close the diagnostic binding itself.
      void globalThis.__shellNavigationLifecycle(token, kind, persisted, performance.now(), error).catch(() => {});
    };
    emit('document-start');
    addEventListener('pagehide', (event) => emit('page-hide', event.persisted));
    addEventListener('pageshow', (event) => emit('page-show', event.persisted));
    if (recordOriginatingError) {
      const classify = (value) => {
        const details = typeof value === 'string' ? value : String(value?.message ?? '');
        const url = correlateExactUrl ? /https?:\/\/[^\s"'<>]+/u.exec(details)?.[0]?.replace(/\.$/u, '') : null;
        return { xhr: /XMLHttpRequest cannot load/iu.test(details), notifications: /\/api\/notifications(?:[/?\s.]|$)/iu.test(details),
          accessControl: /access control/iu.test(details), target: url?.startsWith(`${location.origin}/`) ? url : null };
      };
      addEventListener('error', event => emit('document-error', false, classify(event.message)));
      addEventListener('unhandledrejection', event => emit('document-unhandled-rejection', false, classify(event.reason)));
    }
  }, { recordOriginatingError: guarded || legacyFocused, correlateExactUrl: legacyFocused });
  page.on('request', (request) => {
    const { route, sameOrigin } = classifyUrl(request.url());
    const resource = request.resourceType();
    const navigation = request.isNavigationRequest() && resource === 'document';
    if (!navigation && !['xhr', 'fetch'].includes(resource) && route !== 'external') return;
    let mainFrame = null;
    try { mainFrame = request.frame() === page.mainFrame(); } catch { /* Frame unavailable before some navigations. */ }
    const predecessor = request.redirectedFrom();
    const entry = {
      requestId: ++requestNumber, documentAtRequest: documentId, awaitingDocumentStart,
      navigation, mainFrame, route, sameOrigin,
      method: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'].includes(request.method())
        ? request.method() : 'other',
      resource: ['xhr', 'fetch', 'document'].includes(resource) ? resource : 'other',
      redirectFrom: predecessor ? requests.get(predecessor)?.requestId ?? null : null,
    };
    requests.set(request, entry);
    if (legacyFocused && sameOrigin) {
      const entries = requestsByUrl.get(request.url()) ?? [];
      entries.push(entry);
      requestsByUrl.set(request.url(), entries);
    }
    if (navigation && mainFrame !== false) {
      latestNavigationId = entry.requestId;
      awaitingDocumentStart = true;
    }
    if (sameOrigin && !navigation && mainFrame !== false && entry.method === 'GET' &&
        ['xhr', 'fetch'].includes(resource) && !route.startsWith('hub-')) pendingGets.add(entry);
    record('request-start', entry);
  });
  page.on('response', (response) => {
    const entry = requests.get(response.request());
    if (entry) record('response', { ...entry, status: response.status() });
  });
  page.on('requestfinished', (request) => {
    const entry = requests.get(request);
    if (!entry) return;
    pendingGets.delete(entry);
    record('request-finished', entry);
  });
  page.on('requestfailed', (request) => {
    const entry = requests.get(request);
    if (!entry) return;
    pendingGets.delete(entry);
    record('request-failed', { ...entry, canceled: cancel(request.failure()?.errorText) });
  });
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) record('main-frame-navigated', { ...classifyUrl(frame.url()), latestNavigationId });
  });
  page.on('websocket', (socket) => {
    const target = classifyUrl(socket.url());
    const socketDocument = documentId;
    record('socket-observed', { ...target, socketDocument });
    socket.on('close', () => record('socket-closed', { ...target, socketDocument }));
    socket.on('socketerror', (error) => record('socket-error', { ...target, socketDocument, canceled: cancel(error) }));
  });
  navigationTraces.set(page, {
    start() {
      startedAt = performance.now();
      record = (kind, details) => {
        if (result.events.length >= 240) { result.droppedEvents += 1; return; }
        result.events.push({
          sequence: result.events.length + 1, ms: Math.round(performance.now() - startedAt), phase: activeCheck,
          kind, lastObservedDocument: documentId, ...details,
        });
      };
      record('capture-start', { pendingGets: [...pendingGets] });
    },
    async cross(navigate) {
      const documentBeforeDeparture = documentId;
      const pendingForDeparture = () => [...pendingGets].filter((entry) =>
        entry.documentAtRequest === documentBeforeDeparture || entry.documentAtRequest === null);
      const ids = () => pendingForDeparture().map((entry) => entry.requestId);
      const before = ids();
      const started = performance.now();
      if (mode === 'SettleTrackedGets') {
        while (pendingForDeparture().length && performance.now() - started < 2_000) await delay(25);
      }
      const after = ids();
      const departure = guarded ? { documentBeforeDeparture } : { documentBeforeLegacy: documentBeforeDeparture };
      result.settlement = {
        ...departure, before, after, elapsedMs: Math.round(performance.now() - started),
        timedOut: mode === 'SettleTrackedGets' && after.length > 0,
      };
      record(guarded ? 'guarded-navigation-requested' : 'legacy-navigation-requested', departure);
      await navigate();
    },
    pageError(details) {
      const target = /https?:\/\/[^\s"'<>]+/u.exec(details)?.[0]?.replace(/\.$/u, '');
      record('uncaught-page-error', {
        ...(target ? classifyUrl(target) : { route: 'unknown', sameOrigin: null }),
        errorKind: /XMLHttpRequest cannot load/iu.test(details) ? 'XHR load error' : 'other',
        accessControl: /access control/iu.test(details),
        ...(legacyFocused ? { exactUrlRequestIds: (requestsByUrl.get(target) ?? []).map(entry => entry.requestId) } : {}),
      });
    },
    stop() {
      record('capture-end', {});
      record = () => {};
    },
  });
}

function recordFailure(name, error) {
  const sourceLine = /app-shell-real-acceptance\.mjs:(\d+):\d+/.exec(error.stack ?? '')?.[1];
  receipt.failures.push({ phase: name, type: error.name, sourceLine });
}

async function check(name, action) {
  activeCheck = name;
  try {
    await action();
    receipt.completed.push(name);
  } catch (error) {
    recordFailure(name, error);
  } finally {
    activeCheck = 'between checks';
  }
}

function recordBrowserEvent(kind, details) {
  if (receipt.browserEvents.length < 120) receipt.browserEvents.push({ phase: activeCheck, kind, ...details });
}

async function newPage(options = {}, trace = null) {
  const context = await browser.newContext({ baseURL: origin, locale: 'en-US', viewport: { width: 1366, height: 900 }, ...options });
  await context.route(externalOnly || postLoginWorkspaceDiagnostic ? (url) => url.origin !== origin : '**/*', (route) => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    receipt.unexpectedOrigins += 1;
    return route.abort();
  });
  if (legacyMode !== 'Off' || guardedMode !== 'Off' || postLoginWorkspaceDiagnostic || projectActivePairPlan || projectOverviewPagePair) {
    await context.routeWebSocket((url) => classifyUrl(url.href).sameOrigin !== true, (socket) => {
      receipt.unexpectedOrigins += 1;
      return socket.close();
    });
  }
  const language = options.locale === 'ja-JP' ? 'ja' : 'en';
  await context.addInitScript(value => localStorage.setItem('coglatas.locale', value), language);
  const page = await context.newPage();
  if (trace === 'legacy') await traceNavigation(page, legacyMode, trace);
  if (trace === 'guarded-workspace') await traceNavigation(page, guardedMode, trace);
  page.on('pageerror', ({ name, message }) => {
    const details = `${name} ${message}`;
    const errorKind = /XMLHttpRequest cannot load/iu.test(details) ? 'XHR load error' : 'Other page error';
    const target = /\/api\/notifications(?:[/?\s.]|$)/iu.test(details) ? 'notifications' : 'other';
    receipt.pageErrors.push(legacyMode === 'Off' && guardedMode === 'Off' && !postLoginWorkspaceDiagnostic ? name : errorKind);
    recordBrowserEvent('page-error', { errorKind, target, accessControl: /access control/iu.test(details) });
    navigationTraces.get(page)?.pageError(details);
  });
  page.on('requestfailed', (request) => {
    const path = new URL(request.url()).pathname;
    if (!/^\/api\/notifications(?:\/|$)/u.test(path)) return;
    const diagnostic = request.failure()?.errorText ?? '';
    recordBrowserEvent('notification-request-failed', { canceled: /aborted|cancelled|canceled/iu.test(diagnostic) });
  });
  page.on('response', (response) => {
    if (/^\/api\/notifications(?:\/|$)/u.test(new URL(response.url()).pathname)) {
      recordBrowserEvent('notification-response', { status: response.status() });
    }
  });
  return page;
}

async function signIn(page, actor) {
  // Mirrors the maintained Session-resolution fixture's initial Tenant hint.
  // No authentication cookie is installed. The real login creates the session.
  await page.context().addCookies([{ name: config.tenantCookieName, value: config.alpha.slug, url: origin, httpOnly: true, sameSite: 'Lax' }]);
  await page.goto('/app/login');
  await page.getByTestId('login-email').fill(actor.email);
  await page.getByTestId('login-password').fill(actor.password);
  const submit = page.getByTestId('login-submit');
  if (legacyFocused || postLoginWorkspaceDiagnostic) {
    const [response] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).origin === origin &&
        new URL(response.url()).pathname === '/api/auth/login' && response.request().method() === 'POST', { timeout: 15_000 }),
      submit.press('Enter'),
    ]);
    assert.equal(response.status(), 200);
  } else {
    await submit.press('Enter');
  }
  await expect(page).toHaveURL(`${origin}/app/workspaces`, legacyFocused || postLoginWorkspaceDiagnostic ? { timeout: 15_000 } : undefined);
  const user = await getJson(page, '/api/auth/me');
  assert.ok(user.email === actor.email);
  assert.equal(user.systemRole, 0);
  return user;
}

async function getJson(page, path, status = 200) {
  const response = await page.request.get(path, { maxRedirects: 0 });
  if (response.status() !== status) {
    receipt.failedRead = legacyMode === 'Off' && !postLoginWorkspaceDiagnostic && !projectActivePairPlan && !projectOverviewPagePair
      ? { path, status: response.status() }
      : { route: classifyUrl(path).route, status: response.status() };
  }
  assert.equal(response.status(), status);
  if (status === 200) return response.json();
}

async function checkCurrentTenant(page, tenant) {
  const current = await getJson(page, '/api/tenants/current');
  assert.ok(current.tenantId === tenant.id && current.tenantSlug === tenant.slug);
  assert.equal(current.isPlatformScope, false);
  assert.equal(current.allowTenantSwitching, true);
}

async function openAuthorizedProjectOverview(page, mark) {
  mark('session-sign-in');
  await signIn(page, dualMember);
  await checkCurrentTenant(page, config.alpha);
  mark('authorized-project-read');
  const project = await getJson(page, `/api/projects/${config.alphaProjectId}`);
  assert.ok(project.id === config.alphaProjectId && config.alpha.workspaceIds.includes(project.workspaceId));
  mark('active-authorized-workspace');
  const workspaces = await workspaceValues(page, config.alpha.workspaceIds);
  await expect(workspaces).toHaveValue('');
  await workspaces.selectOption(project.workspaceId);
  await expect(workspaces).toHaveValue(project.workspaceId);
  mark('scoped-project-navigation');
  await page.goto(`/app/projects/${config.alphaProjectId}`);
  await expect(await workspaceValues(page, config.alpha.workspaceIds)).toHaveValue(project.workspaceId);
  mark('project-heading-and-selected-overview');
  const scope = page.getByTestId('project-detail-page');
  const title = page.getByRole('heading', { level: 1, name: project.title, exact: true });
  const header = scope.locator('header').filter({ has: title });
  const tab = scope.locator('#project-view-tab-overview');
  const panel = scope.locator('#project-view-panel-overview');
  await expect(header).toBeVisible();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await expect(tab).toHaveAttribute('aria-controls', 'project-view-panel-overview');
  await expect(panel).toHaveAttribute('aria-labelledby', 'project-view-tab-overview');
  const panelHeading = panel.getByRole('heading', { level: 2 }).and(panel.locator('#project-overview-title'));
  await expect(panelHeading).toBeVisible();
  await expect(scope.locator('#project-view-tab-list')).toBeVisible();
  assert.ok(page.url() === `${origin}/app/projects/${config.alphaProjectId}`);
  return { header, title: header.getByRole('heading', { level: 1, name: project.title, exact: true }), panel, async ready() {
    return await tab.getAttribute('aria-selected') === 'true' && await panel.isVisible() &&
      await panelHeading.isVisible() && await scope.locator('#project-view-tab-list').isVisible();
  } };
}

const openProjectComparisonPage = viewport => newPage({ viewport, locale: 'ja-JP', deviceScaleFactor: 1,
  reducedMotion: 'reduce', colorScheme: 'light', serviceWorkers: 'block' });

async function runExactProjectActivePair() {
  phase = 'exact project active pair';
  const { runProjectActivePair } = await import('./project-active-pair-runtime.mjs');
  receipt.projectActivePair = await runProjectActivePair({ browser, planFile: projectActivePairPlan,
    manifest: config.frontendManifest, directory: join(dirname(receiptPath), 'restricted-project-active-pair'),
    makeProductPage: viewport => newPage({ viewport, locale: 'ja-JP', deviceScaleFactor: 1, reducedMotion: 'reduce', colorScheme: 'light' }),
    productProject: openAuthorizedProjectOverview });
  assert.equal(receipt.projectActivePair.wrongState, 'product-wrong-selected-panel');
  assert.ok(receipt.projectActivePair.rows.every(row => row.result === 'structurally-comparable-ready-state'));
}

async function runExactProjectOverviewPagePair() {
  phase = 'exact project Overview page-level heading pair';
  const { runProjectOverviewPageComparison } = await import('./project-overview-page-runtime.mjs');
  receipt.projectOverviewPagePair = await runProjectOverviewPageComparison({ browser, manifest: config.frontendManifest,
    directory: join(dirname(receiptPath), 'restricted-project-overview-page'), makeProductPage: openProjectComparisonPage,
    productProject: openAuthorizedProjectOverview });
  assert.equal(receipt.projectOverviewPagePair.wrongState, 'product-list-rejected-as-overview');
  assert.ok(receipt.projectOverviewPagePair.rows.every(row => row.result === 'comparable-project-title-at-ready-overview'));
}

async function csrfHeaders(page) {
  const csrf = await getJson(page, '/api/security/csrf-token');
  assert.match(csrf.headerName, /^[A-Za-z0-9-]+$/);
  assert.ok(csrf.token);
  return { [csrf.headerName]: csrf.token };
}

async function selectTenant(page, tenant, expectedStatus) {
  const response = await page.request.post('/api/tenants/switch', {
    headers: await csrfHeaders(page), data: { tenantId: tenant.id }, maxRedirects: 0,
  });
  if (response.status() !== expectedStatus) receipt.failedSwitch = { status: response.status(), expectedStatus };
  assert.equal(response.status(), expectedStatus);
  const cookieHeaders = response.headersArray().filter(({ name }) => name.toLowerCase() === 'set-cookie');
  if (expectedStatus === 200) {
    const selected = await response.json();
    assert.ok(selected.id === tenant.id);
    assert.equal(cookieHeaders.length, 1);
    assert.ok(cookieHeaders[0].value.startsWith(`${config.tenantCookieName}=`));
    assert.match(cookieHeaders[0].value, /;\s*httponly\b/i);
  } else {
    assert.equal(cookieHeaders.length, 0);
  }
}

async function workspaceValues(page, ids) {
  const switcher = page.getByTestId('workspace-switcher');
  await expect.poll(() => switcher.locator('option').evaluateAll(options => options.map(option => option.value).filter(Boolean).sort().join(',')))
    .toBe([...ids].sort().join(','));
  return switcher;
}

async function setupWorkspaceChannel(owner, member) {
  const workspaceId = config.alpha.workspaceIds[0];
  const directoryPath = `/api/workspaces/${workspaceId}/chat-channels`;
  const ownerDirectory = await getJson(owner, directoryPath);
  assert.equal(ownerDirectory.canCreate, true);
  const title = 'Shell 3734 Workspace Channel';
  const createdResponse = await owner.request.post(directoryPath, {
    headers: { ...await csrfHeaders(owner), 'Idempotency-Key': randomUUID() },
    data: { name: title, visibility: 'PublicWithinScope' }, maxRedirects: 0,
  });
  assert.equal(createdResponse.status(), 200, 'Scoped Workspace Channel creation must succeed for the persisted Workspace Owner.');
  const channel = await createdResponse.json();
  assert.match(channel.id, uuid);
  assert.ok(channel.workspaceId === workspaceId && channel.name === title);
  assert.equal(channel.visibility, 'PublicWithinScope');
  assert.equal(channel.isMember, true);
  assert.equal(channel.canManage, true);

  const memberDirectory = await getJson(member, directoryPath);
  assert.equal(memberDirectory.canCreate, false);
  const listed = memberDirectory.items.find(item => item.id === channel.id);
  assert.ok(listed?.canJoin && !listed.isMember);
  const joinedResponse = await member.request.post(`${directoryPath}/${channel.id}/join`, {
    headers: await csrfHeaders(member), maxRedirects: 0,
  });
  assert.equal(joinedResponse.status(), 200, 'Ordinary Workspace Member must join using the canonical public-channel API.');
  const joined = await joinedResponse.json();
  assert.ok(joined.id === channel.id && joined.workspaceId === workspaceId && joined.isMember);
  assert.equal(joined.canManage, false);
  const detail = await getJson(member, `/api/conversations/${channel.id}`);
  assert.ok(detail.id === channel.id && detail.workspaceId === workspaceId && detail.title === title);
  assert.ok(detail.type === 10 || detail.type === 'WorkspaceChannel');
  return { id: channel.id, title };
}

async function checkConversation(page, target, route, key) {
  const detailPath = `/api/conversations/${target.id}`;
  const responses = [];
  const observeResponse = response => {
    const path = new URL(response.url()).pathname;
    if (path === detailPath || path === `${detailPath}/messages`) responses.push({ kind: path === detailPath ? 'detail' : 'messages', status: response.status() });
  };
  page.on('response', observeResponse);
  try {
    await page.goto(route);
    await expect(page.getByRole('heading', { name: target.title, exact: true })).toBeVisible();
  } catch (error) {
    const control = await page.request.get(detailPath, { maxRedirects: 0 });
    const detail = control.ok() ? await control.json() : null;
    receipt.observations[key] = {
      detailStatus: control.status(), browserResponses: responses,
      workspaceMatches: detail?.workspaceId === config.alpha.workspaceIds[0],
      expectedTitleInResponse: detail?.title === target.title,
      mappedPagePresent: await page.getByTestId('channel-messaging-page').count() > 0,
      expectedTitleInDom: await page.getByText(target.title, { exact: true }).count() > 0,
    };
    throw error;
  } finally {
    page.off('response', observeResponse);
  }
}

function expireOnlySyntheticSession() {
  const executable = process.env.COGLATAS_SHELL_PSQL;
  assert.ok(executable && process.env.PGPASSWORD);
  const sql = fileURLToPath(new URL('./app-shell-expire-session.sql', import.meta.url));
  const result = execFileSync(executable, ['-h', '127.0.0.1', '-p', '45432', '-U', 'coglatas_smoke',
    '-w', '-X', '-qAt', '-d', config.database, '-v', 'disposable=yes', '-v', `email=${expirySubject.email}`,
    '-f', sql], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  assert.equal(result.trim(), '1');
}

async function verifyConversationRoutes(dual, target) {
  const legacyTrace = navigationTraces.get(dual);
  legacyTrace?.start();
  await check('guarded canonical Conversation route', () => checkConversation(dual, target,
    `${alphaMain}/channels/${target.id}`, 'canonicalConversation'));
  await check('legacy Conversation route', () => {
    const navigate = () => checkConversation(dual, target, `/app/conversations/${target.id}`, 'legacyConversation');
    return legacyTrace ? legacyTrace.cross(navigate) : navigate();
  });
  if (legacyFocused) await delay(250);
  legacyTrace?.stop();
}

async function runFocusedLegacy() {
  receipt.legacyFocused = true;
  phase = 'focused ordinary Workspace Member Session login';
  const dual = await newPage({}, 'legacy');
  await signIn(dual, dualMember);
  await checkCurrentTenant(dual, config.alpha);
  const picker = await workspaceValues(dual, config.alpha.workspaceIds);
  await picker.selectOption(config.alpha.workspaceIds[0]);
  await expect(picker).toHaveValue(config.alpha.workspaceIds[0]);
  receipt.completed.push('ordinary Workspace Member normal Session login and correct Workspace selection');
  phase = 'focused scoped Owner Workspace Channel setup';
  const owner = await newPage();
  await signIn(owner, expirySubject);
  await checkCurrentTenant(owner, config.alpha);
  const target = await setupWorkspaceChannel(owner, dual);
  await owner.context().close();
  receipt.completed.push('scoped Workspace Owner creates a public Channel and ordinary member joins');
  await verifyConversationRoutes(dual, target);
  await dual.context().close();
}

async function runPostLoginWorkspaceDiagnostic() {
  receipt.postLoginWorkspaceDiagnostic = { sameOriginInterception: false, arms: [] };
  for (const mode of ['replace', 'stay']) {
    const arm = { mode, landingVerified: false, endingVerified: false };
    receipt.postLoginWorkspaceDiagnostic.arms.push(arm);
    const firstError = receipt.pageErrors.length;
    await check(`post-login Workspace ${mode}`, async () => {
      const page = await newPage();
      const trace = await tracePostLoginWorkspace(page, origin);
      try {
        await signIn(page, expirySubject);
        await checkCurrentTenant(page, config.alpha);
        await expect(page.getByTestId('workspace-dashboard')).toBeVisible();
        arm.landingVerified = true;
        trace.mark('verified-workspace-landing');
        if (mode === 'replace') {
          trace.mark('explicit-replacement-requested');
          const response = await page.goto('/app/workspaces');
          assert.equal(response?.status(), 200);
        } else {
          trace.mark('stay-on-current-document');
        }
        await expect(page).toHaveURL(`${origin}/app/workspaces`);
        await expect(page.getByTestId('workspace-dashboard')).toBeVisible();
        await delay(750);
        arm.endingVerified = true;
        trace.mark('capture-end');
      } finally {
        arm.trace = trace.receipt();
        await page.context().close();
        arm.uncaughtPageErrors = receipt.pageErrors.slice(firstError);
      }
    });
  }
}

function traceTaskHistory(page) {
  const trace = { events: [], dropped: 0 };
  receipt.taskHistoryDiagnostic = trace;
  const started = performance.now();
  let frameNavigation = 0;
  let nextRequestId = 0;
  const requests = new WeakMap();
  function classify(value) {
    const url = new URL(value, origin);
    if (url.origin !== origin) return 'external';
    if (url.pathname === taskRoute) return 'target-task-document';
    if (url.pathname === '/app/workspaces') return 'workspaces-document';
    if (url.pathname === `/api/tasks/${config.alphaTaskId}`) return 'target-task-api';
    if (url.pathname === `/api/projects/${config.alphaProjectId}`) return 'target-parent-project-api';
    if (url.pathname === '/api/projects') return 'projects-inventory-api';
    return routeClass(url.pathname);
  }
  function record(event, details = {}) {
    if (trace.events.length >= 360) { trace.dropped++; return; }
    trace.events.push({ event, ms: Math.round(performance.now() - started), frameNavigation, ...details });
  }
  const hooks = {
    request(request) {
      const resource = request.resourceType();
      if (!['xhr', 'fetch', 'document', 'script'].includes(resource)) return;
      const route = classify(request.url());
      if (route === 'other' && resource !== 'document' && resource !== 'script') return;
      const entry = { requestId: ++nextRequestId, route: resource === 'script' && route === 'other' ? 'frontend-script' : route,
        resource, get: request.method() === 'GET', frameAtStart: frameNavigation };
      requests.set(request, entry);
      record('request-start', entry);
    },
    response(response) {
      const entry = requests.get(response.request());
      if (entry) record('response', { ...entry, status: response.status() });
    },
    requestfinished(request) {
      const entry = requests.get(request);
      if (entry) record('request-finished', entry);
    },
    requestfailed(request) {
      const entry = requests.get(request);
      if (entry) record('request-failed', { ...entry, canceled: /abort|cancel/iu.test(request.failure()?.errorText ?? '') });
    },
    framenavigated(frame) {
      if (frame !== page.mainFrame()) return;
      frameNavigation++;
      record('main-frame-navigated', { route: classify(frame.url()) });
    },
    domcontentloaded() { record('domcontentloaded', { route: classify(page.url()) }); },
    load() { record('load', { route: classify(page.url()) }); },
  };
  for (const [event, handler] of Object.entries(hooks)) page.on(event, handler);
  return {
    mark: record,
    async captureFailure() {
      try {
        trace.failure = { route: classify(page.url()), markers: await page.evaluate(({ heading, workspaceId }) => {
          const task = document.querySelector('[data-testid="task-detail-page"]');
          const picker = document.querySelector('[data-testid="workspace-switcher"]');
          return {
            documentReady: document.readyState,
            shell: Boolean(document.querySelector('[data-testid="app-shell"]')),
            taskPage: Boolean(task),
            hasExpectedHeading: Array.from(task?.querySelectorAll('h1') ?? []).some(node => node.textContent?.trim() === heading),
            taskLoading: Boolean(task?.querySelector('app-inline-loading')),
            taskDenied: Boolean(task?.querySelector('app-permission-denied')),
            taskEmptyOrError: Boolean(task?.querySelector('app-empty-state')),
            taskHierarchy: Boolean(task?.querySelector('[data-testid="project-task-hierarchy"]')),
            workspace: !picker ? 'picker-absent' : !picker.value ? 'unselected' : picker.value === workspaceId ? 'expected' : 'other',
          };
        }, { heading: config.alphaTaskHeading, workspaceId: config.alpha.workspaceIds[0] }) };
      } catch {
        trace.failure = { route: classify(page.url()), markers: 'unavailable' };
      }
    },
    stop() { for (const [event, handler] of Object.entries(hooks)) page.off(event, handler); },
  };
}

async function runStockShell() {
  phase = 'signed-out and legacy sign-in';
  const guest = await newPage();
  await guest.goto(`${alphaMain}/files`);
  await expect(guest).toHaveURL(`${origin}/app/login`);
  await expect(guest.getByTestId('app-shell')).toHaveCount(0);
  await guest.goto('/app/signin');
  await expect(guest).toHaveURL(`${origin}/app/login`);
  await guest.context().close();
  receipt.completed.push('signed-out deep guard and sign-in alias');

  phase = 'dual member session setup';
  const dual = await newPage({}, legacyMode === 'Off' ? null : 'legacy');
  const dualUser = await signIn(dual, dualMember);
  await checkCurrentTenant(dual, config.alpha);
  const listed = await getJson(dual, '/api/tenants/my');
  assert.ok(listed.some(row => row.id === config.alpha.id) && listed.some(row => row.id === config.beta.id));
  receipt.completed.push('normal Session login and both authorized Tenant list entries');
  const workspaces = await workspaceValues(dual, config.alpha.workspaceIds);
  await check('Workspace keyboard preference and guarded route priority', async () => {
    await expect(workspaces).toHaveValue('');
    const availableOptions = await workspaces.locator('option').evaluateAll(options => options.map(option => option.value));
    assert.equal(availableOptions[0], '');
    const preferenceIndex = availableOptions.indexOf(config.alpha.workspaceIds[1]);
    assert.ok(preferenceIndex === 1 || preferenceIndex === 2);
    await workspaces.focus();
    await dual.keyboard.press(preferenceIndex === 2 ? 'End' : 'ArrowDown');
    await dual.keyboard.press('Enter');
    await expect(workspaces).toHaveValue(config.alpha.workspaceIds[1]);
    await dual.reload();
    await expect(workspaces).toHaveValue(config.alpha.workspaceIds[1]);
    await dual.goto(`${alphaMain}/files`);
    await expect(workspaces).toHaveValue(config.alpha.workspaceIds[0]);
  });

  await check('real permitted switch and per-Tenant Shell rehydration', async () => {
    await selectTenant(dual, config.beta, 200);
    await checkCurrentTenant(dual, config.beta);
    assert.ok((await getJson(dual, '/api/auth/me')).userId === dualUser.userId);
    await dual.goto('/app/workspaces');
    await expect(await workspaceValues(dual, config.beta.workspaceIds)).toHaveValue(config.beta.workspaceIds[0]);
    await dual.goto(`${alphaSecond}/files`);
    await expect(dual).toHaveURL(`${origin}/app/workspaces`);
    await selectTenant(dual, config.alpha, 200);
    await dual.goto('/app/workspaces');
    await checkCurrentTenant(dual, config.alpha);
    await expect(await workspaceValues(dual, config.alpha.workspaceIds)).toHaveValue(config.alpha.workspaceIds[0]);
  });

  phase = 'denied actor session setup';
  const denied = await newPage({ viewport: { width: 320, height: 844 }, hasTouch: true },
    guardedMode === 'Off' ? null : 'guarded-workspace');
  const deniedUser = await signIn(denied, deniedMember);
  await check('real forbidden switch, unchanged identity and guarded foreign Workspace', async () => {
    await checkCurrentTenant(denied, config.alpha);
    assert.ok(!(await getJson(denied, '/api/tenants/my')).some(row => row.id === config.beta.id));
    await selectTenant(denied, config.beta, 400);
    await checkCurrentTenant(denied, config.alpha);
    assert.ok((await getJson(denied, '/api/auth/me')).userId === deniedUser.userId);
    const guardedTrace = navigationTraces.get(denied);
    const navigate = async () => {
      await denied.goto(`${betaMain}/files`);
      await expect(denied).toHaveURL(`${origin}/app/workspaces`);
    };
    if (guardedTrace) {
      guardedTrace.start();
      try {
        await guardedTrace.cross(navigate);
        await delay(150);
      } finally {
        guardedTrace.stop();
      }
    } else {
      await navigate();
    }
  });
  await check('mobile containment and focus, viewport teardown and touch navigation', async () => {
    const trigger = denied.getByTestId('mobile-nav-toggle');
    const drawer = denied.getByTestId('mobile-navigation');
    await trigger.press('Enter');
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    for (const key of ['Shift+Tab', 'Tab', 'Tab']) {
      await denied.keyboard.press(key);
      await expect.poll(() => drawer.evaluate(element => element.contains(document.activeElement))).toBe(true);
    }
    await denied.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    await trigger.press('Enter');
    await denied.setViewportSize({ width: 1200, height: 844 });
    await expect(drawer).toHaveAttribute('aria-hidden', 'true');
    await expect(denied.locator('#app-shell-main-content')).toBeFocused();
    await denied.setViewportSize({ width: 390, height: 844 });
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await trigger.tap();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await drawer.getByRole('link', { name: 'Home', exact: true }).tap();
    await expect(denied).toHaveURL(`${origin}/app/home`);
    await expect(drawer).toHaveAttribute('aria-hidden', 'true');
  });
  await denied.context().close();

  let expired;
  let expirySignedIn = false;
  let conversationTarget = { id: config.alphaConversationId, title: config.alphaConversationHeading };
  if (provisionWorkspaceChannel) {
    conversationTarget = null;
    await check('scoped Workspace Owner creates a public Channel and ordinary member joins', async () => {
      // Retain this Owner session for the expiry control, so the same synthetic
      // actor never has a second unrevoked session during the one-row expiry step.
      expired = await newPage();
      await signIn(expired, expirySubject);
      expirySignedIn = true;
      await checkCurrentTenant(expired, config.alpha);
      await checkCurrentTenant(dual, config.alpha);
      conversationTarget = await setupWorkspaceChannel(expired, dual);
    });
    await check('stock unsupported ProjectLinked Conversation is safely unavailable', async () => {
      await getJson(dual, `/api/conversations/${config.alphaConversationId}`, 400);
    });
  }

  await check('persisted sole-session expiry, intercepted 401, Shell clear and fresh login', async () => {
    if (!expired) {
      expired = await newPage();
      await signIn(expired, expirySubject);
      expirySignedIn = true;
    }
    assert.ok(expirySignedIn, 'The dedicated session must have completed normal login.');
    await expect(expired.getByTestId('app-shell')).toBeVisible();
    expireOnlySyntheticSession();
    await Promise.all([
      expired.waitForResponse(response => new URL(response.url()).pathname === '/api/auth/me' && response.status() === 401),
      expired.getByRole('link', { name: 'Account', exact: true }).first().press('Enter'),
    ]);
    await expect(expired).toHaveURL(`${origin}/app/session-expired`);
    await expect(expired.getByTestId('app-shell')).toHaveCount(0);
    await expired.context().close();
    const fresh = await newPage();
    await signIn(fresh, expirySubject);
    await checkCurrentTenant(fresh, config.alpha);
    await fresh.context().close();
  });

  if (conversationTarget) await verifyConversationRoutes(dual, conversationTarget);
  await check('U-22 Task deep link and history', async () => {
    const trace = taskHistoryDiagnostic ? traceTaskHistory(dual) : null;
    try {
      trace?.mark('workspaces-goto');
      await dual.goto('/app/workspaces');
      trace?.mark('task-goto');
      await dual.goto(taskRoute);
      trace?.mark('first-heading-assertion');
      await expect(dual.getByRole('heading', { name: config.alphaTaskHeading, exact: true })).toBeVisible();
      trace?.mark('history-back');
      await dual.goBack();
      await expect(dual).toHaveURL(`${origin}/app/workspaces`);
      trace?.mark('history-forward');
      await dual.goForward();
      await expect(dual.getByRole('heading', { name: config.alphaTaskHeading, exact: true })).toBeVisible();
      trace?.mark('assertions-passed');
    } catch (error) {
      await trace?.captureFailure();
      throw error;
    } finally {
      trace?.stop();
    }
  });
  await dual.context().close();
}

try {
  assert.equal((await fetch(`${origin}/health/ready`, { redirect: 'error' })).status, 200);
  const hostedIndex = await fetch(`${origin}/app/index.html`, { redirect: 'error' });
  assert.equal(hostedIndex.status, 200);
  assert.equal(createHash('sha256').update(Buffer.from(await hostedIndex.arrayBuffer())).digest('hex'), producer.indexHash);
  if (legacyFocused) await runFocusedLegacy();
  else if (postLoginWorkspaceDiagnostic) await runPostLoginWorkspaceDiagnostic();
  else if (projectActivePairPlan) await runExactProjectActivePair();
  else if (projectOverviewPagePair) await runExactProjectOverviewPagePair();
  else await runStockShell();
  phase = 'sanitized browser diagnostics';
  assert.deepEqual(receipt.pageErrors, []);
  assert.equal(receipt.unexpectedOrigins, 0);
  receipt.status = receipt.failures.length ? 'failed' : 'passed';
  if (receipt.status === 'failed') process.exitCode = 1;
} catch (error) {
  receipt.status = 'failed';
  recordFailure(phase, error);
  process.exitCode = 1;
} finally {
  await browser.close();
  writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`);
  console.log(`App Shell acceptance ${receipt.status}.`);
}
