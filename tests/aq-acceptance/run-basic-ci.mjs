import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { closeSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { request } from '@playwright/test';
import { suites, selectSyntheticProject, verifyPlaywrightReport, verifyBrowserReceipt } from './basic-ci-evidence.mjs';

const origin = 'http://127.0.0.1:8080';
const control = '/control';
const contexts = [];
const receipt = { schemaVersion: 1, scope: 'AQ_BASIC_BROWSER_SYNTHETIC',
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
async function context() {
  const api = await request.newContext({ baseURL: origin, timeout: 30_000 });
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
async function login(email, password) {
  assert.match(email, /^[^@]+@example\.test$/i);
  const client = await context();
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
    COGLATAS_AQ_PROGRAM_CODE: programCode,
    COGLATAS_AQ_SURVEY_CODE: survey.code,
    COGLATAS_AQ_PRESENTATION_TITLE: title,
    COGLATAS_AQ_GUEST_QUESTION_LABEL: label,
    COGLATAS_AQ_PRESENTATION_ID: protectedSurvey.presentationId,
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
    assert.equal(result.signal, null);
    assert.equal(result.status, 0, 'Browser suite failed');
    receipt.cases.push(...verifyPlaywrightReport(suite, JSON.parse(readFileSync(reportFile, 'utf8'))));
  } finally { closeSync(fd); }
}
try {
  assert.equal(process.env.COGLATAS_AQ_SYNTHETIC_ORIGIN, origin);
  const fixture = await seed();
  for (const suite of Object.keys(suites)) runSuite(suite, fixture);
  receipt.qualification = 'BOUNDED_PASS';
  verifyBrowserReceipt(receipt);
} catch {
  receipt.qualification = 'INCOMPLETE';
  process.exitCode = 1;
} finally {
  for (const client of contexts) await client.dispose();
  receipt.phase = phase;
  writeFileSync(control + '/result.json', JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log('AQ basic browser qualification: ' + receipt.qualification + '; phase: ' + phase);
}
