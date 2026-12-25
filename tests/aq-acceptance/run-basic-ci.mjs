import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { closeSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { request } from '@playwright/test';
import { browserFailureSummary, suites, selectSyntheticProject, suitesForProfile, scopeForProfile, verifyPlaywrightReport, verifyBrowserReceipt } from './basic-ci-evidence.mjs';

const origin = 'http://127.0.0.1:8080';
const control = '/control';
const contexts = [];
const profile = process.env.AQ_BROWSER_PROFILE ?? 'basic';
const receipt = { schemaVersion: 1, scope: scopeForProfile(profile),
  qualification: 'INCOMPLETE', release: 'RELEASE_NO_GO', cases: [] };
let phase = 'ADMISSION';

function required(name) {
  const value = process.env[name];
  assert.ok(value, 'Missing isolated fixture configuration');
  return value;
}
function guid(value) {
  assert.match(value, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i);
  return value;
}
function rows(body) {
  const list = Array.isArray(body) ? body : body?.items ?? body?.data?.items ?? body?.data;
  assert.ok(Array.isArray(list), 'Unexpected fixture list contract');
  return list;
}
async function context(tenantSlug) {
  const api = await request.newContext({ baseURL: origin, timeout: 30_000,
    ...(tenantSlug ? { extraHTTPHeaders: { 'X-Tenant-Slug': tenantSlug } } : {}) });
  contexts.push(api);
  return api;
}
async function api(client, method, path, expected, data, idempotencyKey) {
  const headers = {};
  if (method !== 'GET') {
    const response = await client.get('/api/security/csrf-token');
    assert.equal(response.status(), 200, 'Fixture CSRF admission');
    const csrf = await response.json();
    assert.ok(typeof csrf.token === 'string' && typeof csrf.headerName === 'string');
    headers[csrf.headerName] = csrf.token;
  }
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  const response = await client.fetch(path, { method, data, headers });
  if (response.status() !== expected) {
    receipt.httpStatus = { expected, observed: response.status() };
    throw new Error('Unexpected fixture HTTP status');
  }
  const body = await response.json();
  return body?.data ?? body;
}
async function login(email, password, tenantSlug) {
  assert.match(email, /^[^@]+@example\.test$/i);
  const client = await context(tenantSlug);
  const body = await api(client, 'POST', '/api/auth/login', 200, { email, password });
  return { client, id: guid(body.userId ?? body.id) };
}
async function createEvent(client, projectId, title) {
  const startAt = new Date(Date.now() - 10 * 60_000).toISOString();
  const endAt = new Date(Date.now() + 2 * 60 * 60_000).toISOString();
  const event = await api(client, 'POST', '/api/events', 200, {
    projectId, title, startsAt: startAt, endsAt: endAt, status: 1,
  });
  const eventId = guid(event.id);
  const route = '/api/v1/core/events/' + eventId;
  await api(client, 'PATCH', route + '/feedback-settings', 200, {
    expectedVersionNo: 1, startAt, endAt, timeZone: 'UTC', nameMode: 'anonymous',
  });
  return { eventId, route, startAt, endAt };
}
async function createSurvey(client, projectId, actorId, event, title, label, role) {
  const core = '/api/v1/core';
  const presentation = await api(client, 'POST', event.route + '/presentations', 201, {
    schedule: { title, startAt: event.startAt, endAt: event.endAt },
  });
  const presentationId = guid(presentation.presentation.id);
  await api(client, 'PUT', core + '/presentations/' + presentationId + '/participants', 200, {
    expectedVersionNo: presentation.versionNo, assignments: [{ role, personRef: actorId }], pendingPresenters: [],
  });
  const form = await api(client, 'POST', core + '/forms', 201, {
    owner: { scopeType: 'project', scopeId: projectId }, purpose: 'survey', title,
  });
  const common = await api(client, 'POST', core + '/forms/' + guid(form.id) + '/versions', 201, {
    expectedVersionNo: form.versionNo, action: 'publish',
    fields: [{ fieldKey: 'comment', label, type: 'text', required: true }],
  });
  const campaign = await api(client, 'POST', event.route + '/survey-campaigns', 201, {
    formDefinitionId: form.id, policyRef: event.eventId,
  });
  const campaignRoute = core + '/survey-campaigns/' + guid(campaign.id);
  const target = await api(client, 'POST', campaignRoute + '/targets', 201, {
    presentationId, commonVersionId: guid(common.id), settings: { enabled: true, resultsStopped: false },
  });
  const current = await api(client, 'GET', campaignRoute, 200);
  await api(client, 'PATCH', campaignRoute, 200, {
    expectedVersionNo: current.versionNo, enabled: true, published: true,
  });
  assert.ok(typeof target.surveyEntryRef === 'string' && target.surveyEntryRef.length > 0);
  return { presentationId, targetId: guid(target.id), code: target.surveyEntryRef };
}
async function publishProgram(client, event, survey) {
  const route = event.route + '/feedback-settings';
  const current = await api(client, 'GET', route, 200);
  const selection = await api(client, 'PATCH', route, 200, {
    expectedVersionNo: current.versionNo, publicFields: ['title'],
    programTargets: [{ presentationId: survey.presentationId, targetId: survey.targetId }],
  });
  const readiness = await api(client, 'GET', event.route + '/program-readiness', 200);
  assert.equal(readiness.ready, true, 'Synthetic program not ready');
  const published = await api(client, 'PATCH', route, 200, {
    expectedVersionNo: selection.versionNo, programPublished: true,
  });
  const code = await api(client, 'POST', event.route + '/program-code/rotate', 200, {
    expectedVersionNo: published.versionNo,
  });
  assert.ok(typeof code.entryRef === 'string' && code.entryRef.length > 0);
  return code.entryRef;
}
async function seed() {
  phase = 'FIXTURE_LOGIN';
  const actorEmail = required('COGLATAS_BROWSER_SMOKE_EMAIL');
  const actorPassword = required('COGLATAS_BROWSER_SMOKE_PASSWORD');
  const owner = await login(required('COGLATAS_SEED_ADMIN_EMAIL'), required('COGLATAS_SEED_ADMIN_PASSWORD'));
  const actor = await login(actorEmail, actorPassword);
  assert.notEqual(owner.id, actor.id);
  phase = 'FIXTURE_TENANT';
  const tenant = await api(actor.client, 'GET', '/api/tenants/current', 200);
  assert.equal(tenant.isAvailable, true);
  assert.equal(tenant.isPlatformScope, false);
  assert.equal(tenant.tenantSlug, 'default');
  phase = 'FIXTURE_WORKSPACE';
  const workspaces = rows(await api(actor.client, 'GET', '/api/workspaces', 200));
  const workspace = workspaces.filter(row => row.name === 'Browser Smoke Workspace');
  assert.equal(workspace.length, 1);
  const workspaceId = guid(workspace[0].id);
  phase = 'FIXTURE_PROJECT';
  const projects = rows(await api(actor.client, 'GET', '/api/projects?workspaceId=' + workspaceId, 200));
  const projectId = selectSyntheticProject(projects, workspaceId);
  const surveyGroup = await api(actor.client, 'POST', `/api/workspaces/${workspaceId}/groups`, 200, {
    name: 'Synthetic AQ Survey Group', groupType: 3,
  });
  const surveyGroupId = guid(surveyGroup.id);

  phase = 'FIXTURE_GRANTS';
  for (const capabilityKey of ['survey.manage', 'survey.questions.edit', 'presentation.assign',
    'feedback.moderate', 'feedback.read.managed']) {
    const grant = await api(owner.client, 'POST', '/api/tenant/capability-grants', 200, {
      subjectUserId: actor.id, capabilityKey, scopeType: 1, scopeId: workspaceId,
      expiresAt: new Date(Date.now() + 2 * 60 * 60_000).toISOString(),
    });
    assert.equal(grant.subjectUserId, actor.id);
    assert.equal(grant.capabilityKey, capabilityKey);
  }
  const operator = await login(actorEmail, actorPassword);

  phase = 'FIXTURE_EVENTS';
  const authoring = await createEvent(operator.client, projectId, 'Synthetic AQ authoring');
  const publicEvent = await createEvent(operator.client, projectId, 'Synthetic AQ public');
  const protectedEvent = await createEvent(operator.client, projectId, 'Synthetic AQ protected');

  phase = 'FIXTURE_PUBLIC';
  const title = 'Synthetic basic presentation';
  const label = 'Synthetic guest question';
  const survey = await createSurvey(operator.client, projectId, actor.id, publicEvent, title, label, 'presenter');
  const programCode = await publishProgram(operator.client, publicEvent, survey);

  phase = 'FIXTURE_FEEDBACK';
  const protectedSurvey = await createSurvey(operator.client, projectId, actor.id, protectedEvent,
    'Synthetic protected presentation', 'Synthetic public comment', 'reviewer');
  for (const browserName of ['chromium', 'webkit']) {
    const guest = await context();
    const publicPath = '/api/v1/public/surveys/' + protectedSurvey.code;
    const schema = await api(guest, 'GET', publicPath, 200);
    assert.equal(schema.receptionState, 'open');
    const result = await api(guest, 'POST', publicPath + '/submissions', 201, {
      versionRef: schema.versionRef, schemaDigest: schema.schemaDigest,
      answers: [{ fieldKey: 'comment', value: 'Synthetic feedback for ' + browserName }],
      accountOptIn: false,
    }, randomUUID());
    assert.equal(result.accepted, true);
  }
  return {
    COGLATAS_AQ_SYNTHETIC_ORIGIN: origin,
    COGLATAS_AQ_SYNTHETIC_EMAIL: actorEmail,
    COGLATAS_AQ_SYNTHETIC_PASSWORD: actorPassword,
    COGLATAS_AQ_SYNTHETIC_TENANT_SLUG: tenant.tenantSlug,
    COGLATAS_AQ_WORKSPACE_ID: workspaceId,
    COGLATAS_AQ_EVENT_ID: authoring.eventId,
    COGLATAS_AQ_EVENT_PROJECT_ID: projectId,
    COGLATAS_AQ_SURVEY_GROUP_ID: surveyGroupId,
    COGLATAS_AQ_PROGRAM_CODE: programCode,
    COGLATAS_AQ_SURVEY_CODE: survey.code,
    COGLATAS_AQ_PRESENTATION_TITLE: title,
    COGLATAS_AQ_GUEST_QUESTION_LABEL: label,
    COGLATAS_AQ_PRESENTATION_ID: protectedSurvey.presentationId,
  };
}
async function crossTenantScope(slug, email, password, workspaceName, projectTitle) {
  phase = 'FIXTURE_LOGIN';
  const owner = await login(email, password, slug);
  phase = 'FIXTURE_TENANT';
  const tenant = await api(owner.client, 'GET', '/api/tenants/current', 200);
  assert.equal(tenant.tenantSlug, slug);
  assert.equal(tenant.isAvailable, true);
  assert.equal(tenant.isPlatformScope, false);
  const tenantId = guid(tenant.tenantId);
  phase = 'FIXTURE_WORKSPACE';
  const matches = rows(await api(owner.client, 'GET', '/api/workspaces', 200))
    .filter(workspace => workspace.name === workspaceName);
  assert.equal(matches.length, 1);
  const workspaceId = guid(matches[0].id);
  phase = 'FIXTURE_PROJECT';
  const projectId = selectSyntheticProject(
    rows(await api(owner.client, 'GET', '/api/projects?workspaceId=' + workspaceId, 200)),
    workspaceId, projectTitle);
  phase = 'FIXTURE_GRANTS';
  for (const capabilityKey of ['survey.manage', 'survey.questions.edit', 'presentation.assign']) {
    const grant = await api(owner.client, 'POST', '/api/tenant/capability-grants', 200, {
      subjectUserId: owner.id, capabilityKey, scopeType: 1, scopeId: workspaceId,
      expiresAt: new Date(Date.now() + 2 * 60 * 60_000).toISOString(),
    });
    assert.equal(grant.tenantId, tenantId);
    assert.equal(grant.subjectUserId, owner.id);
    assert.equal(grant.capabilityKey, capabilityKey);
  }
  const refreshed = await login(email, password, slug);
  assert.equal(refreshed.id, owner.id);
  return { ...refreshed, tenantId, workspaceId, projectId };
}

async function seedCrossTenant() {
  const password = required('COGLATAS_SECURITY_CI_PASSWORD');
  const alphaSlug = 'security-alpha', betaSlug = 'security-beta';
  const alphaEmail = 'security-alpha-owner@example.test', betaEmail = 'security-beta-owner@example.test';
  const alpha = await crossTenantScope(alphaSlug, alphaEmail, password,
    'SEC-02 Alpha Workspace Canary', 'SEC-02 Alpha Private Project Canary');
  const beta = await crossTenantScope(betaSlug, betaEmail, password,
    'SEC-02 Beta Workspace Canary', 'SEC-02 Beta Private Project Canary');
  assert.notEqual(alpha.id, beta.id);
  assert.notEqual(alpha.tenantId, beta.tenantId);
  assert.notEqual(alpha.workspaceId, beta.workspaceId);
  assert.notEqual(alpha.projectId, beta.projectId);
  phase = 'FIXTURE_POSITIVE_CONTROL';
  // Establish actual equivalent authority in Beta, rather than accepting a denial
  // from an actor who cannot author or publish even within their own Tenant.
  const form = await api(beta.client, 'POST', '/api/v1/core/forms', 201, {
    owner: { scopeType: 'workspace', scopeId: beta.workspaceId },
    purpose: 'survey', title: 'Synthetic Beta positive control',
  });
  const formRoute = '/api/v1/core/forms/' + guid(form.id);
  const draft = await api(beta.client, 'PUT', formRoute + '/question-draft', 200, {
    expectedVersionNo: 0, fields: [{ fieldKey: 'positive', label: 'Synthetic Beta question', type: 'text', required: true }],
  });
  assert.ok(draft.revision > 0);
  const version = await api(beta.client, 'POST', formRoute + '/versions', 201, {
    expectedVersionNo: form.versionNo, action: 'publish', expectedDraftRevision: draft.revision,
  });
  assert.equal(version.versionNo, 1);
  const saved = await api(beta.client, 'GET', formRoute + '/versions/' + guid(version.id), 200);
  assert.equal(saved.fields.length, 1);
  assert.equal(saved.fields[0].fieldKey, 'positive');
  phase = 'FIXTURE_EVENTS';
  const event = await createEvent(alpha.client, alpha.projectId, 'Synthetic AQ cross-Tenant authoring');
  const group = await api(alpha.client, 'POST', `/api/workspaces/${alpha.workspaceId}/groups`, 200, {
    name: 'Synthetic AQ Survey Group', groupType: 3,
  });
  const groupId = guid(group.id);
  const groupProject = await api(alpha.client, 'POST', `/api/workspaces/${alpha.workspaceId}/projects`, 201, {
    title: 'Synthetic AQ Group Project', groupId, visibility: 1,
  }, randomUUID());
  assert.equal(groupProject.groupId, groupId);
  const groupEvent = await createEvent(alpha.client, guid(groupProject.id), 'Synthetic AQ Group Survey Event');
  phase = 'FIXTURE_AUTHORIZATION_SETTLE';
  const deadline = Date.now() + 25_000;
  for (const actor of [alpha, beta]) {
    let settled = false;
    while (!settled && Date.now() < deadline) {
      const snapshot = await api(actor.client, 'GET', '/internal/browser-smoke/authorization-outbox', 200);
      settled = snapshot.isSettled === true;
      if (!settled) await delay(200);
    }
    assert.ok(settled, 'Synthetic authorization changes did not settle');
  }
  return {
    COGLATAS_AQ_SYNTHETIC_ORIGIN: origin,
    COGLATAS_AQ_SYNTHETIC_EMAIL: alphaEmail,
    COGLATAS_AQ_SYNTHETIC_PASSWORD: password,
    COGLATAS_AQ_SYNTHETIC_TENANT_SLUG: alphaSlug,
    COGLATAS_AQ_FOREIGN_EMAIL: betaEmail,
    COGLATAS_AQ_FOREIGN_PASSWORD: password,
    COGLATAS_AQ_FOREIGN_TENANT_SLUG: betaSlug,
    COGLATAS_AQ_WORKSPACE_ID: alpha.workspaceId,
    COGLATAS_AQ_EVENT_ID: event.eventId,
    COGLATAS_AQ_EVENT_PROJECT_ID: alpha.projectId,
    COGLATAS_AQ_SURVEY_GROUP_ID: groupId,
    COGLATAS_AQ_GROUP_EVENT_ID: groupEvent.eventId,
  };
}

function runSuite(suite, fixture) {
  phase = 'BROWSER_' + suite.toUpperCase();
  const reportFile = control + '/' + suite + '.private.json';
  const fd = openSync(control + '/' + suite + '.private.log', 'wx', 0o600);
  try {
    const escaped = suites[suite].map(title => title.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&'));
    const result = spawnSync(process.execPath, ['node_modules/@playwright/test/cli.js', 'test',
      '--config=tests/aq-acceptance/playwright.config.ts', '--reporter=json',
      '--output=' + control + '/results-' + suite, '--grep=(?:' + escaped.join('|') + ')$',
    ], {
      env: { ...process.env, ...fixture, COGLATAS_AQ_BROWSER_SUITE: suite,
        PLAYWRIGHT_JSON_OUTPUT_FILE: reportFile },
      stdio: ['ignore', fd, fd], timeout: 15 * 60_000,
    });
    let report;
    try {
      report = JSON.parse(readFileSync(reportFile, 'utf8'));
      assert.equal(result.signal, null);
      assert.equal(result.status, 0, 'Browser suite failed');
      receipt.cases.push(...verifyPlaywrightReport(suite, report));
    } catch (error) {
      try { receipt.browserFailure = browserFailureSummary(suite, report); }
      catch { receipt.browserFailure = browserFailureSummary(suite, null); }
      throw error;
    }
  } finally { closeSync(fd); }
}
try {
  assert.equal(process.env.COGLATAS_AQ_SYNTHETIC_ORIGIN, origin);
  let fixture = {};
  if (profile === 'cross-tenant') fixture = await seedCrossTenant();
  if (profile === 'basic') fixture = await seed();
  for (const suite of suitesForProfile(profile)) runSuite(suite, fixture);
  receipt.qualification = 'BOUNDED_PASS';
  verifyBrowserReceipt(receipt, profile);
} catch {
  receipt.qualification = 'INCOMPLETE';
  process.exitCode = 1;
} finally {
  for (const client of contexts) await client.dispose();
  receipt.phase = phase;
  writeFileSync(control + '/result.json', JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log('AQ basic browser qualification: ' + receipt.qualification + '; phase: ' + phase);
}
