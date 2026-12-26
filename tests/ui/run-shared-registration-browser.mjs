import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { request } from '@playwright/test';
import { verifySharedRegistrationBrowser } from './shared-registration-journey.mjs';
import { validDismissEvidence, validShareAccessEvidence, validSharePanelEvidence, validIssueAbortEvidence, validTemplateSaveAbortEvidence, validTransportFailure,
  verifySharedRegistrationReceipt } from './shared-registration-browser-evidence.mjs';

const source = process.env.TARGET_SHA;
const baseURL = 'http://127.0.0.1:8080';
const output = '/control/result.json';
let phase = 'ADMISSION';
let profile = null;
let transportFailure;
let diagnostics = {};
let admin;
let receipt = { schemaVersion: 1, qualification: 'INCOMPLETE', release: 'RELEASE_NO_GO' };
try {
  assert.equal(process.env.PLAYWRIGHT_BASE_URL, baseURL);
  assert.match(source, /^[a-f0-9]{40}$/u);
  const email = process.env.COGLATAS_SEED_ADMIN_EMAIL;
  const password = process.env.COGLATAS_SEED_ADMIN_PASSWORD;
  const inviteePassword = process.env.SHARED_REGISTRATION_GUEST_PASSWORD;
  assert.equal(email, 'shared-registration-owner@example.test');
  assert.ok(password && inviteePassword && password !== inviteePassword);
  admin = await request.newContext({ baseURL, timeout: 30_000 });
  phase = 'FIXTURE_LOGIN';
  const csrfResponse = await admin.get('/api/security/csrf-token');
  assert.equal(csrfResponse.status(), 200);
  const csrf = await csrfResponse.json();
  assert.ok(typeof csrf.headerName === 'string' && typeof csrf.token === 'string');
  const login = await admin.post('/api/auth/login', { data: { email, password }, headers: { [csrf.headerName]: csrf.token } });
  assert.equal(login.status(), 200);
  const actor = await login.json();
  assert.equal(actor.email, email);
  assert.equal(actor.workspaces.length, 1);
  const workspaceId = actor.workspaces[0].id;
  assert.match(workspaceId, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u);
  const tenantResponse = await admin.get('/api/tenants/current');
  assert.equal(tenantResponse.status(), 200);
  const tenant = await tenantResponse.json();
  assert.equal(tenant.tenantSlug, 'default');
  assert.equal(tenant.isAvailable, true);
  assert.equal(tenant.isPlatformScope, false);
  const cases = await verifySharedRegistrationBrowser({ api: admin, workspaceId, baseURL, inviteePassword,
    onPhase: (engine, next, failure, evidence = {}) => {
      profile = engine;
      phase = next;
      transportFailure = failure;
      diagnostics = evidence;
    } });
  phase = 'RECEIPT';
  receipt = { schemaVersion: 1, sourceSha: source, scope: 'ISOLATED_SHARED_REGISTRATION_REAL_BROWSER',
    qualification: 'BOUNDED_PASS', release: 'RELEASE_NO_GO', cases };
  verifySharedRegistrationReceipt(receipt, source);
} catch {
  receipt = { schemaVersion: 1, qualification: 'INCOMPLETE', release: 'RELEASE_NO_GO', phase, profile };
  const { dismissEvidence, shareAccessEvidence, sharePanelEvidence, issueAbortEvidence, templateSaveAbortEvidence } = diagnostics;
  if (validTransportFailure(phase, transportFailure)) receipt.transportFailure = transportFailure;
  if (validDismissEvidence(phase, dismissEvidence)) receipt.dismissEvidence = dismissEvidence;
  if (validShareAccessEvidence(phase, shareAccessEvidence)) receipt.shareAccessEvidence = shareAccessEvidence;
  if (validSharePanelEvidence(phase, sharePanelEvidence)) receipt.sharePanelEvidence = sharePanelEvidence;
  if (validIssueAbortEvidence(phase, transportFailure, issueAbortEvidence)) receipt.issueAbortEvidence = issueAbortEvidence;
  if (validTemplateSaveAbortEvidence(phase, transportFailure, templateSaveAbortEvidence))
    receipt.templateSaveAbortEvidence = templateSaveAbortEvidence;
  process.exitCode = 1;
} finally {
  try { await admin?.dispose(); }
  catch { receipt = { schemaVersion: 1, qualification: 'INCOMPLETE', release: 'RELEASE_NO_GO', phase: 'CLEANUP' }; process.exitCode = 1; }
  // Credentials, browser storage, DOM and response bodies stay private.
  writeFileSync(output, JSON.stringify(receipt) + '\n', { flag: 'wx', mode: 0o600 });
  console.log('Shared registration browser: ' + receipt.qualification);
}
