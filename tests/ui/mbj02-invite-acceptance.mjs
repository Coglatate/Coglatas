import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium, expect, request, webkit } from '@playwright/test';

const baseURL = requiredEnv('PLAYWRIGHT_BASE_URL');
const adminEmail = requiredSyntheticEmail('COGLATAS_MBJ02_ADMIN_EMAIL');
const adminDisplayName = process.env.COGLATAS_MBJ02_ADMIN_DISPLAY_NAME?.trim() || 'MBJ02 System Admin';
const adminPassword = requiredEnv('COGLATAS_MBJ02_ADMIN_PASSWORD');
const inviteeEmail = requiredSyntheticEmail('COGLATAS_MBJ02_INVITEE_EMAIL');
const inviteeDisplayName = process.env.COGLATAS_MBJ02_INVITEE_DISPLAY_NAME?.trim() || 'MBJ02 Invited User';
const inviteePassword = requiredEnv('COGLATAS_MBJ02_INVITEE_PASSWORD');
const revokedEmail = requiredSyntheticEmail('COGLATAS_MBJ02_REVOKED_EMAIL');
const expiredEmail = requiredSyntheticEmail('COGLATAS_MBJ02_EXPIRED_EMAIL');
const mismatchTargetEmail = requiredSyntheticEmail('COGLATAS_MBJ02_MISMATCH_TARGET_EMAIL');
const mismatchOtherEmail = requiredSyntheticEmail('COGLATAS_MBJ02_MISMATCH_OTHER_EMAIL');
const crossTenantEmail = requiredSyntheticEmail('COGLATAS_MBJ02_CROSS_TENANT_EMAIL');
const crossTenantToken = requiredEnv('COGLATAS_MBJ02_CROSS_TENANT_TOKEN');
const crossTenantWorkspaceId = requiredEnv('COGLATAS_MBJ02_CROSS_TENANT_WORKSPACE_ID');
const workspaceRoleMember = 3;

const evidence = {
  journey: 'MBJ-02',
  baseURL,
  syntheticEmails: {
    administrator: adminEmail,
    acceptedInvitee: inviteeEmail,
    revokedInvitee: revokedEmail,
    expiredInvitee: expiredEmail,
    mismatchTarget: mismatchTargetEmail,
    mismatchOther: mismatchOtherEmail,
    crossTenantInvitee: crossTenantEmail
  },
  steps: [],
  secretMaterialRecorded: false
};

const admin = await newApiContext();
try {
  const ready = await admin.get('/health/ready');
  record('health-ready', 'GET', '/health/ready', ready.status());
  requireStatus(ready, 200, 'health readiness');

  const adminCsrf = await getCsrf(admin, 'admin-login-csrf');
  const loginResponse = await admin.post('/api/auth/login', {
    data: { email: adminEmail, password: adminPassword },
    headers: { [adminCsrf.headerName]: adminCsrf.token }
  });
  record('administrator-login', 'POST', '/api/auth/login', loginResponse.status(), '[credential body redacted]');
  requireStatus(loginResponse, 200, 'administrator login');
  const adminLogin = await readJson(loginResponse, 'administrator login response');
  const adminUserId = requiredString(adminLogin, 'userId', 'administrator login response');
  requireEqual(adminLogin.email, adminEmail, 'administrator login email');
  requireEqual(adminLogin.displayName, adminDisplayName, 'administrator display name');
  requireArray(adminLogin.workspaces, 'administrator workspaces');
  if (adminLogin.workspaces.length !== 1) {
    throw new Error(`MBJ-02 requires exactly one bootstrap Workspace; got ${adminLogin.workspaces.length}.`);
  }
  const workspaceId = requiredString(adminLogin.workspaces[0], 'id', 'administrator Workspace');

  const createCsrf = await getCsrf(admin, 'admin-create-csrf');

  const acceptedInvite = await createInvite(admin, createCsrf, {
    workspaceId,
    email: inviteeEmail,
    role: workspaceRoleMember,
    expiresAt: null
  }, 'accepted-invite-create');
  const acceptedInviteId = requiredString(acceptedInvite, 'id', 'accepted invite response');
  const acceptedToken = extractInviteToken(acceptedInvite, 'accepted invite response');
  requireEqual(acceptedInvite.email, inviteeEmail, 'accepted invite email');
  requireEqual(acceptedInvite.workspaceId, workspaceId, 'accepted invite Workspace');
  requireEqual(acceptedInvite.role, 'Member', 'accepted invite role');

  const invited = await newApiContext();
  try {
    const validate = await invited.get(`/api/invites/validate?token=${encodeURIComponent(acceptedToken)}`);
    record('anonymous-validate', 'GET', '/api/invites/validate?token=[redacted]', validate.status());
    requireStatus(validate, 200, 'anonymous invite validation');
    const validation = await readJson(validate, 'anonymous invite validation response');
    requireEqual(validation.valid, true, 'invite validation valid flag');
    requireEqual(validation.email, inviteeEmail, 'invite validation email');
    requireEqual(validation.role, 'Member', 'invite validation role');

    const inviteeCsrf = await getCsrf(invited, 'invitee-accept-csrf');
    const accept = await invited.post('/api/invites/accept', {
      data: { token: acceptedToken, displayName: inviteeDisplayName, password: inviteePassword },
      headers: { [inviteeCsrf.headerName]: inviteeCsrf.token }
    });
    record('anonymous-accept', 'POST', '/api/invites/accept', accept.status(), '[invite token and password redacted]');
    requireStatus(accept, 200, 'anonymous invite acceptance');
    const accepted = await readJson(accept, 'anonymous invite acceptance response');
    const inviteeUserId = requiredString(accepted, 'userId', 'anonymous invite acceptance response');
    requireEqual(accepted.email, inviteeEmail, 'accepted user email');
    requireEqual(accepted.displayName, inviteeDisplayName, 'accepted user display name');
    requireArray(accepted.workspaces, 'accepted user workspaces');
    if (!accepted.workspaces.some((workspace) => workspace?.id === workspaceId)) {
      throw new Error('Accepted user response does not contain the invited Workspace.');
    }
    if (!accepted.currentWorkspace || accepted.currentWorkspace.id !== workspaceId) {
      throw new Error('Accepted user currentWorkspace does not match the invited Workspace.');
    }

    const me = await invited.get('/api/auth/me');
    record('accepted-session-me', 'GET', '/api/auth/me', me.status());
    requireStatus(me, 200, 'accepted session current-user lookup');
    const currentUser = await readJson(me, 'accepted session current-user response');
    requireEqual(currentUser.userId, inviteeUserId, 'accepted session user id');
    requireEqual(currentUser.email, inviteeEmail, 'accepted session email');

    const memberCsrf = await getCsrf(invited, 'bulk-member-denial-csrf');
    const memberBulk = await invited.post('/api/admin/invites/bulk', {
      data: {
        workspaceId,
        emails: [`mbj02-bulk-denied-${randomUUID()}@example.test`],
        role: workspaceRoleMember,
        expiresAt: null
      },
      headers: { [memberCsrf.headerName]: memberCsrf.token }
    });
    record('bulk-member-denied', 'POST', '/api/admin/invites/bulk', memberBulk.status());
    requireStatus(memberBulk, 403, 'ordinary member bulk creation denial');

    evidence.accepted = {
      inviteId: acceptedInviteId,
      userId: inviteeUserId,
      workspaceId
    };
  } finally {
    await invited.dispose();
  }

  const reuse = await newApiContext();
  try {
    const reuseCsrf = await getCsrf(reuse, 'reuse-csrf');
    const reused = await reuse.post('/api/invites/accept', {
      data: { token: acceptedToken, displayName: 'Reuse Attempt', password: inviteePassword },
      headers: { [reuseCsrf.headerName]: reuseCsrf.token }
    });
    record('used-invite-rejected', 'POST', '/api/invites/accept', reused.status(), '[invite token and password redacted]');
    requireStatus(reused, 404, 'used invite reuse rejection');
  } finally {
    await reuse.dispose();
  }

  const loginAfterAccept = await newApiContext();
  try {
    const loginCsrf = await getCsrf(loginAfterAccept, 'post-accept-login-csrf');
    const login = await loginAfterAccept.post('/api/auth/login', {
      data: { email: inviteeEmail, password: inviteePassword },
      headers: { [loginCsrf.headerName]: loginCsrf.token }
    });
    record('post-accept-login', 'POST', '/api/auth/login', login.status(), '[credential body redacted]');
    requireStatus(login, 200, 'post-accept login');
    const loginBody = await readJson(login, 'post-accept login response');
    requireEqual(loginBody.userId, evidence.accepted.userId, 'post-accept login user id');
    requireEqual(loginBody.email, inviteeEmail, 'post-accept login email');

    const postLoginMe = await loginAfterAccept.get('/api/auth/me');
    record('post-accept-login-me', 'GET', '/api/auth/me', postLoginMe.status());
    requireStatus(postLoginMe, 200, 'post-accept login current-user lookup');
    const postLoginCurrentUser = await readJson(postLoginMe, 'post-accept login current-user response');
    requireEqual(postLoginCurrentUser.userId, evidence.accepted.userId, 'post-accept login current-user id');
  } finally {
    await loginAfterAccept.dispose();
  }

  const revokedInvite = await createInvite(admin, createCsrf, {
    workspaceId,
    email: revokedEmail,
    role: workspaceRoleMember,
    expiresAt: null
  }, 'revoked-invite-create');
  const revokedInviteId = requiredString(revokedInvite, 'id', 'revoked invite response');
  const revokedToken = extractInviteToken(revokedInvite, 'revoked invite response');
  const revoke = await admin.post(`/api/admin/invites/${revokedInviteId}/revoke`, {
    headers: { [createCsrf.headerName]: createCsrf.token }
  });
  record('administrator-revoke', 'POST', '/api/admin/invites/{id}/revoke', revoke.status());
  requireStatus(revoke, 200, 'administrator invite revoke');

  const revokedAnonymous = await newApiContext();
  try {
    const validateRevoked = await revokedAnonymous.get(`/api/invites/validate?token=${encodeURIComponent(revokedToken)}`);
    record('revoked-validate-rejected', 'GET', '/api/invites/validate?token=[redacted]', validateRevoked.status());
    requireStatus(validateRevoked, 404, 'revoked invite validation rejection');
    const revokedCsrf = await getCsrf(revokedAnonymous, 'revoked-accept-csrf');
    const acceptRevoked = await revokedAnonymous.post('/api/invites/accept', {
      data: { token: revokedToken, displayName: 'Revoked User', password: inviteePassword },
      headers: { [revokedCsrf.headerName]: revokedCsrf.token }
    });
    record('revoked-accept-rejected', 'POST', '/api/invites/accept', acceptRevoked.status(), '[invite token and password redacted]');
    requireStatus(acceptRevoked, 404, 'revoked invite acceptance rejection');
  } finally {
    await revokedAnonymous.dispose();
  }
  evidence.revokedInviteId = revokedInviteId;

  const expiresAt = new Date(Date.now() + 5000).toISOString();
  const expiredInvite = await createInvite(admin, createCsrf, {
    workspaceId,
    email: expiredEmail,
    role: workspaceRoleMember,
    expiresAt
  }, 'expired-invite-create');
  const expiredInviteId = requiredString(expiredInvite, 'id', 'expired invite response');
  const expiredToken = extractInviteToken(expiredInvite, 'expired invite response');

  const expiredAnonymous = await newApiContext();
  try {
    const deadline = Date.now() + 15000;
    let finalValidationStatus = 0;
    while (Date.now() < deadline) {
      const response = await expiredAnonymous.get(`/api/invites/validate?token=${encodeURIComponent(expiredToken)}`);
      finalValidationStatus = response.status();
      if (finalValidationStatus === 404) {
        break;
      }
      if (finalValidationStatus !== 200) {
        throw new Error(`expired invite validation returned unexpected HTTP ${finalValidationStatus}.`);
      }
      await delay(500);
    }
    record('expired-validate-rejected', 'GET', '/api/invites/validate?token=[redacted]', finalValidationStatus);
    if (finalValidationStatus !== 404) {
      throw new Error('Invite did not transition to expired state within the bounded acceptance window.');
    }

    const expiredCsrf = await getCsrf(expiredAnonymous, 'expired-accept-csrf');
    const acceptExpired = await expiredAnonymous.post('/api/invites/accept', {
      data: { token: expiredToken, displayName: 'Expired User', password: inviteePassword },
      headers: { [expiredCsrf.headerName]: expiredCsrf.token }
    });
    record('expired-accept-rejected', 'POST', '/api/invites/accept', acceptExpired.status(), '[invite token and password redacted]');
    requireStatus(acceptExpired, 404, 'expired invite acceptance rejection');
  } finally {
    await expiredAnonymous.dispose();
  }
  evidence.expiredInviteId = expiredInviteId;

  const mismatchInvite = await createInvite(admin, createCsrf, {
    workspaceId,
    email: mismatchTargetEmail,
    role: workspaceRoleMember,
    expiresAt: null
  }, 'mismatch-invite-create');
  const mismatchInviteId = requiredString(mismatchInvite, 'id', 'mismatch invite response');
  const mismatchToken = extractInviteToken(mismatchInvite, 'mismatch invite response');
  const mismatchAnonymous = await newApiContext();
  try {
    const mismatchCsrf = await getCsrf(mismatchAnonymous, 'mismatch-register-csrf');
    const mismatch = await mismatchAnonymous.post('/api/auth/register-by-invite', {
      data: {
        inviteToken: mismatchToken,
        displayName: 'Mismatch Attempt',
        email: mismatchOtherEmail,
        password: inviteePassword
      },
      headers: { [mismatchCsrf.headerName]: mismatchCsrf.token }
    });
    record('mismatched-email-rejected', 'POST', '/api/auth/register-by-invite', mismatch.status(), '[invite token, email and password body redacted]');
    requireStatus(mismatch, 404, 'mismatched email invite registration rejection');

    const stillValid = await mismatchAnonymous.get(`/api/invites/validate?token=${encodeURIComponent(mismatchToken)}`);
    record('mismatch-invite-remains-unused', 'GET', '/api/invites/validate?token=[redacted]', stillValid.status());
    requireStatus(stillValid, 200, 'mismatched email invite must remain unused');
  } finally {
    await mismatchAnonymous.dispose();
  }
  evidence.mismatchInviteId = mismatchInviteId;

  const foreignWorkspaceAttempt = await admin.post('/api/admin/invites', {
    data: {
      workspaceId: crossTenantWorkspaceId,
      email: 'mbj02-cross-admin-attempt@example.test',
      role: workspaceRoleMember,
      expiresAt: null
    },
    headers: { [createCsrf.headerName]: createCsrf.token }
  });
  record('cross-tenant-admin-create-rejected', 'POST', '/api/admin/invites', foreignWorkspaceAttempt.status());
  requireStatus(foreignWorkspaceAttempt, 400, 'cross-tenant Workspace invite creation rejection');

  const crossTenantAnonymous = await newApiContext();
  try {
    const crossValidate = await crossTenantAnonymous.get(`/api/invites/validate?token=${encodeURIComponent(crossTenantToken)}`);
    record('cross-tenant-validate-rejected', 'GET', '/api/invites/validate?token=[redacted]', crossValidate.status());
    requireStatus(crossValidate, 404, 'cross-tenant invite validation rejection');

    const crossCsrf = await getCsrf(crossTenantAnonymous, 'cross-tenant-accept-csrf');
    const crossAccept = await crossTenantAnonymous.post('/api/invites/accept', {
      data: { token: crossTenantToken, displayName: 'Cross Tenant Attempt', password: inviteePassword },
      headers: { [crossCsrf.headerName]: crossCsrf.token }
    });
    record('cross-tenant-accept-rejected', 'POST', '/api/invites/accept', crossAccept.status(), '[invite token and password redacted]');
    requireStatus(crossAccept, 404, 'cross-tenant invite acceptance rejection');
  } finally {
    await crossTenantAnonymous.dispose();
  }

  await verifyBulkInvites(admin, createCsrf, workspaceId);
  await verifyCsvBrowserInvites(admin, workspaceId);
  await verifySharedRegistrationBrowser(admin, workspaceId);

  evidence.administratorUserId = adminUserId;
  evidence.crossTenantWorkspaceId = crossTenantWorkspaceId;

  await mkdir('test-results', { recursive: true });
  await writeFile(
    'test-results/mbj02-invite-runtime.json',
    `${JSON.stringify(evidence, null, 2)}\n`,
    'utf8'
  );
  console.log('MBJ-02 runtime acceptance passed: Admin create, anonymous validate/accept, login, and all required negative paths were verified.');
} finally {
  await admin.dispose();
}

async function newApiContext() {
  return request.newContext({
    baseURL,
    extraHTTPHeaders: {
      'X-Tenant-Slug': 'default'
    }
  });
}

async function getCsrf(api, name) {
  const response = await api.get('/api/security/csrf-token');
  record(name, 'GET', '/api/security/csrf-token', response.status(), '[CSRF token redacted]');
  requireStatus(response, 200, `${name} response`);
  const body = await readJson(response, `${name} response`);
  return {
    token: requiredString(body, 'token', `${name} response`),
    headerName: requiredString(body, 'headerName', `${name} response`)
  };
}

async function verifyBulkInvites(api, csrf, workspaceId) {
  const firstEmail = `mbj02-bulk-${randomUUID()}@example.test`;
  const secondEmail = `mbj02-bulk-${randomUUID()}@example.test`;
  const invalidBatchEmail = `mbj02-bulk-invalid-${randomUUID()}@example.test`;
  const headers = { [csrf.headerName]: csrf.token };
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const bulkData = { workspaceId, role: workspaceRoleMember, expiresAt };

  const invalid = await api.post('/api/admin/invites/bulk', {
    data: { ...bulkData, emails: [invalidBatchEmail, 'not-an-email'] }, headers
  });
  record('bulk-invalid-batch-rejected', 'POST', '/api/admin/invites/bulk', invalid.status());
  requireStatus(invalid, 400, 'invalid bulk batch');

  const response = await api.post('/api/admin/invites/bulk', {
    data: { ...bulkData, emails: [firstEmail, secondEmail, firstEmail.toUpperCase()] }, headers
  });
  record('bulk-create', 'POST', '/api/admin/invites/bulk', response.status(), '[invite tokens redacted]');
  requireStatus(response, 200, 'bulk invitation creation');
  const created = await readJson(response, 'bulk creation response');
  requireArray(created, 'bulk creation response');
  requireEqual(created.length, 2, 'bulk distinct invite count');

  const first = created.find((invite) => invite?.email === firstEmail);
  const second = created.find((invite) => invite?.email === secondEmail);
  if (!first || !second) {
    throw new Error('Bulk response did not preserve recipient identity.');
  }
  const firstId = requiredString(first, 'id', 'first bulk invite');
  const secondId = requiredString(second, 'id', 'second bulk invite');
  const firstToken = extractInviteToken(first, 'first bulk invite');
  const secondToken = extractInviteToken(second, 'second bulk invite');
  if (firstId === secondId || firstToken === secondToken) {
    throw new Error('Bulk response did not issue distinct invite identities and credentials.');
  }
  for (const invite of [first, second]) {
    requireEqual(invite.workspaceId, workspaceId, 'bulk Workspace');
    requireEqual(invite.role, 'Member', 'bulk role');
    requireEqual(Date.parse(invite.expiresAt), Date.parse(expiresAt), 'bulk expiration');
  }

  const list = await api.get('/api/admin/invites?page=1&pageSize=100');
  record('bulk-list-no-credentials', 'GET', '/api/admin/invites', list.status());
  requireStatus(list, 200, 'bulk invitation list');
  const page = await readJson(list, 'bulk invitation list');
  requireArray(page.items, 'bulk invitation list items');
  const listedIds = new Set(page.items.map((invite) => invite?.id));
  if (!listedIds.has(firstId) || !listedIds.has(secondId)) {
    throw new Error('Bulk invitations were not present in the isolated invitation list.');
  }
  if (page.items.some((invite) => invite?.email === invalidBatchEmail)) {
    throw new Error('Rejected bulk batch left a partial invitation.');
  }
  if (page.items.some((invite) => invite?.inviteToken || invite?.inviteUrl)) {
    throw new Error('Invitation listing unexpectedly exposed a creation credential.');
  }

  const anonymous = await newApiContext();
  try {
    for (const [token, email] of [[firstToken, firstEmail], [secondToken, secondEmail]]) {
      const validation = await anonymous.get(`/api/invites/validate?token=${encodeURIComponent(token)}`);
      record('bulk-recipient-validate', 'GET', '/api/invites/validate?token=[redacted]', validation.status());
      requireStatus(validation, 200, 'bulk recipient validation');
      const body = await readJson(validation, 'bulk recipient validation');
      if (body.valid !== true || body.email !== email || body.role !== 'Member') {
        throw new Error('Bulk validation did not preserve the correct recipient and role.');
      }
    }

    const revoke = await api.post(`/api/admin/invites/${firstId}/revoke`, { headers });
    record('bulk-first-revoke', 'POST', '/api/admin/invites/{id}/revoke', revoke.status());
    requireStatus(revoke, 200, 'bulk first invite revoke');
    const denied = await anonymous.get(`/api/invites/validate?token=${encodeURIComponent(firstToken)}`);
    record('bulk-revoked-validation-denied', 'GET', '/api/invites/validate?token=[redacted]', denied.status());
    requireStatus(denied, 404, 'revoked bulk invite validation');
    const retained = await anonymous.get(`/api/invites/validate?token=${encodeURIComponent(secondToken)}`);
    record('bulk-other-invite-retained', 'GET', '/api/invites/validate?token=[redacted]', retained.status());
    requireStatus(retained, 200, 'other bulk invite remains valid');
  } finally {
    await anonymous.dispose();
  }

  const cleanup = await api.post(`/api/admin/invites/${secondId}/revoke`, { headers });
  record('bulk-second-revoke', 'POST', '/api/admin/invites/{id}/revoke', cleanup.status());
  requireStatus(cleanup, 200, 'bulk second invite cleanup');
}

// Use the same issued URL in separate real browser contexts, not a mocked registration endpoint.
// Never persist storage state, traces, screenshots, token-bearing URLs or credentials.
async function verifySharedRegistrationBrowser(api, workspaceId) {
  const storageState = await api.storageState();
  const path = '/api/workspaces/' + encodeURIComponent(workspaceId) + '/registration-links';
  const registerPath = '/api/auth/register-by-shared-link';
  for (const profile of [
    { name: 'chromium-desktop', engine: chromium, viewport: { width: 1280, height: 900 } },
    { name: 'webkit-narrow', engine: webkit, viewport: { width: 390, height: 844 } }
  ]) {
    const browser = await profile.engine.launch();
    let phase = 'manager';
    try {
      const options = { baseURL, viewport: profile.viewport, extraHTTPHeaders: { 'X-Tenant-Slug': 'default' } };
      const manager = await browser.newContext({ ...options, storageState });
      await manager.addInitScript(() => localStorage.setItem('coglatas.locale', 'en'));
      const page = await manager.newPage();
      page.setDefaultTimeout(30_000);
      await page.goto('/app/workspaces/' + workspaceId + '/members', { waitUntil: 'domcontentloaded' });
      const open = page.getByTestId('shared-registration-open');
      await expect(open).toBeEnabled({ timeout: 30_000 });
      await open.click();
      const panel = page.getByTestId('shared-registration-links');
      const save = panel.getByTestId('shared-registration-save');
      await expect(save).toBeEnabled();
      await panel.locator('input[name="limit"]').fill('2');
      await panel.locator('input[name="days"]').fill('7');
      const issuance = page.waitForResponse(response => response.request().method() === 'POST' &&
        new URL(response.url()).pathname === path);
      await save.click();
      const issued = await issuance;
      requireStatus(issued, 201, 'shared browser issuance');
      const data = (await readJson(issued, 'shared browser issuance')).data;
      const linkId = requiredString(data.link, 'linkId', 'shared issuance');
      const token = requiredString(data, 'token', 'shared issuance');
      if (!/^[0-9a-f]{64}$/u.test(token)) throw new Error('Noncanonical shared credential.');
      const urlInput = panel.getByTestId('shared-registration-url');
      await expect(urlInput).toBeVisible();
      const sharedUrl = await urlInput.inputValue();
      const parsed = new URL(sharedUrl);
      if (parsed.origin !== new URL(baseURL).origin || parsed.pathname !== '/app/register/invite' ||
          parsed.search || parsed.hash !== '#shared=' + token)
        throw new Error('Invalid shared URL projection.');
      if (data.share) {
        if (data.share.url !== sharedUrl) throw new Error('QR and shared URL differ.');
        const image = panel.getByTestId('shared-registration-qr');
        await expect(image).toBeVisible();
        await expect.poll(() => image.evaluate(node => node.complete && node.naturalWidth > 0)).toBe(true);
      } else if (['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)) {
        throw new Error('Approved loopback issuance lacked QR material.');
      }

      phase = 'separate-browser-registrations';
      const userIds = [];
      async function register(email, expected) {
        const guest = await browser.newContext(options);
        try {
          await guest.addInitScript(() => localStorage.setItem('coglatas.locale', 'en'));
          const landing = await guest.newPage();
          landing.setDefaultTimeout(30_000);
          await landing.goto(sharedUrl, { waitUntil: 'domcontentloaded' });
          await expect(landing.getByTestId('shared-registration-page')).toBeVisible();
          await expect.poll(() => new URL(landing.url()).hash === '' && new URL(landing.url()).search === '').toBe(true);
          const form = landing.getByTestId('shared-registration-form');
          await expect(form).toBeVisible();
          await form.locator('input[name="displayName"]').fill('Synthetic shared participant');
          await form.locator('input[name="email"]').fill(email);
          await form.locator('input[name="password"]').fill(inviteePassword);
          await form.locator('input[name="passwordAgain"]').fill(inviteePassword);
          const response = landing.waitForResponse(result => result.request().method() === 'POST' &&
            new URL(result.url()).pathname === registerPath);
          await landing.getByTestId('shared-registration-submit').click();
          const accepted = await response;
          requireStatus(accepted, expected, 'shared browser registration');
          if (expected === 200) {
            await landing.waitForURL(url => url.pathname === '/app/workspaces', { timeout: 30_000 });
            const me = await guest.request.get('/api/auth/me');
            requireStatus(me, 200, 'shared browser current session');
            const user = await readJson(me, 'shared current session');
            if (user.email !== email || !user.workspaces.some(item => item.id === workspaceId))
              throw new Error('Shared browser membership/session mismatch.');
            userIds.push(requiredString(user, 'userId', 'shared browser current session'));
          } else {
            await expect(landing.getByRole('alert')).toBeVisible();
            const me = await guest.request.get('/api/auth/me');
            requireStatus(me, 401, 'denied shared registration remains anonymous');
          }
        } finally {
          await guest.close();
        }
      }

      await register('mbj02-shared-' + randomUUID() + '@example.test', 200);
      await register('mbj02-shared-' + randomUUID() + '@example.test', 200);
      if (userIds.length !== 2 || userIds[0] === userIds[1]) throw new Error('Separate user identities were not established.');
      await register('mbj02-shared-' + randomUUID() + '@example.test', 404);

      phase = 'manager-settings';
      await panel.getByTestId('shared-registration-dismiss').click();
      await expect(urlInput).toHaveCount(0);
      await expect(panel.getByTestId('shared-registration-qr')).toHaveCount(0);
      const row = panel.getByTestId('shared-registration-row-' + linkId);
      await expect(row).toContainText('Registered: 2 / 2');
      await row.getByTestId('shared-registration-edit').click();
      await panel.locator('input[name="limit"]').fill('3');
      await panel.locator('input[name="days"]').fill('10');
      const update = page.waitForResponse(response => response.request().method() === 'PATCH' &&
        new URL(response.url()).pathname === path + '/' + linkId);
      await save.click();
      requireStatus(await update, 200, 'shared browser settings');
      await expect(row).toContainText('Registered: 2 / 3');
      await row.getByTestId('shared-registration-revoke').click();
      const revocation = page.waitForResponse(response => response.request().method() === 'POST' &&
        new URL(response.url()).pathname === path + '/' + linkId + '/revoke');
      await panel.getByTestId('shared-registration-confirm-revoke').click();
      requireStatus(await revocation, 200, 'shared browser revocation');
      await expect(row).toContainText('Revoked');
      await register('mbj02-shared-' + randomUUID() + '@example.test', 404);

      const listing = await api.get(path + '?page=1&pageSize=25');
      requireStatus(listing, 200, 'shared registration metadata');
      const metadata = await readJson(listing, 'shared registration metadata');
      const stored = metadata.data.items.find(item => item.linkId === linkId);
      if (!stored || stored.registrationCount !== 2 || stored.registrationLimit !== 3 || !stored.revokedAtUtc ||
          JSON.stringify(metadata).includes(token) || stored.share || stored.tokenHash)
        throw new Error('Persisted registration count or metadata privacy mismatch.');
      evidence.steps.push({ name: 'shared-' + profile.name + '-journey', distinctRegisteredUsers: 2,
        fullLinkDenied: true, settingsChanged: true, revokedLinkDenied: true,
        metadataPrivacyVerified: true, qrVerified: !!data.share });
      await manager.close();
    } catch {
      throw new Error('MBJ-02 shared registration browser journey failed in ' + profile.name + ' at ' + phase + '.');
    } finally {
      await browser.close();
    }
  }
}

async function verifyCsvBrowserInvites(api, workspaceId) {
  // Reuse the authenticated synthetic Admin cookie in memory. Do not write
  // storage state, traces, screenshots, token-bearing URLs or response bodies.
  const storageState = await api.storageState();
  for (const profile of [
    { name: 'chromium-desktop-keyboard', engine: chromium, viewport: { width: 1280, height: 900 } },
    { name: 'webkit-narrow-keyboard', engine: webkit, viewport: { width: 390, height: 844 } }
  ]) {
    const browser = await profile.engine.launch();
    let phase = 'context';
    try {
      const context = await browser.newContext({
        baseURL,
        storageState,
        viewport: profile.viewport,
        extraHTTPHeaders: { 'X-Tenant-Slug': 'default' }
      });
      await context.addInitScript(() => localStorage.setItem('coglatas.locale', 'en'));
      const page = await context.newPage();
      page.setDefaultTimeout(30_000);
      let posts = 0;
      const isBulk = (request) => request.method() === 'POST' &&
        new URL(request.url()).pathname === '/api/admin/invites/bulk';
      page.on('request', (request) => { if (isBulk(request)) posts += 1; });

      phase = 'real-admin-page';
      await page.goto('/app/admin/invites', { waitUntil: 'domcontentloaded' });
      const open = page.getByTestId('invite-admin-open-bulk');
      await expect(open).toBeEnabled({ timeout: 30_000 });
      const firstEmail = 'mbj02-csv-' + randomUUID() + '@example.test';
      const secondEmail = 'mbj02-csv-' + randomUUID() + '@example.test';
      const expectedEmails = [firstEmail, secondEmail];
      const csv = 'name,email\r\n"Example, first",' + firstEmail + '\r\nSecond,' + secondEmail +
        '\r\nDuplicate,' + firstEmail.toUpperCase() + '\r\n';

      phase = 'preview-discard-keyboard';
      await open.focus();
      await open.press('Enter');
      const dialog = page.getByRole('dialog', { name: 'Create bulk invites' });
      const picker = dialog.getByTestId('invite-roster-file');
      const confirm = dialog.getByRole('button', { name: 'Create bulk invites', exact: true });
      await picker.setInputFiles({ name: 'synthetic-roster.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
      await expect(dialog.getByTestId('invite-roster-preview').getByRole('listitem')).toHaveCount(2);
      await expect(confirm).toBeDisabled();
      await dialog.getByRole('button', { name: 'Discard preview' }).press('Enter');
      await expect(dialog.getByTestId('invite-roster-preview')).toHaveCount(0);
      await expect(confirm).toBeDisabled();
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      if (posts !== 0) throw new Error('Preview or discard submitted a command.');

      phase = 'preview-apply';
      await open.press('Enter');
      await picker.setInputFiles({ name: 'synthetic-roster.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
      await expect(dialog.getByTestId('invite-roster-preview').getByRole('listitem')).toHaveText(expectedEmails);
      await expect(confirm).toBeDisabled();
      await dialog.getByTestId('invite-roster-apply').press('Enter');
      await expect(dialog.getByTestId('invite-admin-bulk-emails')).toHaveValue(expectedEmails.join('\n'));
      await expect(confirm).toBeEnabled();
      if (posts !== 0) throw new Error('Applying a preview issued a command.');

      phase = 'real-bulk-command';
      const [response] = await Promise.all([
        page.waitForResponse((response) => isBulk(response.request()), { timeout: 30_000 }),
        confirm.press('Enter')
      ]);
      record('csv-' + profile.name + '-bulk-command', 'POST', '/api/admin/invites/bulk', response.status());
      requireStatus(response, 200, 'browser CSV bulk creation');
      const submitted = response.request().postDataJSON();
      if (posts !== 1 || submitted.workspaceId !== workspaceId || submitted.role !== workspaceRoleMember ||
          JSON.stringify(submitted.emails) !== JSON.stringify(expectedEmails)) {
        throw new Error('Browser did not submit the explicitly applied recipient selection.');
      }

      const created = await readJson(response, 'browser bulk response');
      requireArray(created, 'browser bulk response');
      if (created.length !== 2 || new Set(created.map((item) => item.id)).size !== 2 ||
          new Set(created.map((item) => item.inviteUrl)).size !== 2) {
        throw new Error('Bulk creation response did not contain two distinct links.');
      }

      phase = 'recipient-bound-rendering';
      const results = page.getByTestId('invite-admin-bulk-results');
      await expect(results.getByRole('listitem')).toHaveCount(2);
      for (const email of expectedEmails) {
        const invite = created.find((item) => item.email === email);
        if (!invite || invite.workspaceId !== workspaceId || invite.role !== 'Member') {
          throw new Error('Browser issuance returned a mismatched recipient or Workspace.');
        }
        const token = extractInviteToken(invite, 'browser invite response');
        if (!/^[a-f0-9]{64}$/u.test(token)) throw new Error('Unexpected invite credential shape.');
        const row = results.getByRole('listitem').filter({ has: page.getByText(email, { exact: true }) });
        await expect(row).toHaveCount(1);
        const rendered = await row.locator('.admin-invites__created-url').textContent();
        if (rendered?.trim() !== invite.inviteUrl) {
          throw new Error('The one-time link is not attached to its intended recipient.');
        }
      }

      phase = 'dismiss-and-persist';
      await results.getByRole('button', { name: 'Dismiss links' }).press('Enter');
      await expect(results).toHaveCount(0);
      const visible = await page.locator('body').innerText();
      if (created.some((item) => visible.includes(item.inviteUrl))) {
        throw new Error('Dismissal left a creation credential visible.');
      }
      const list = await api.get('/api/admin/invites?page=1&pageSize=100');
      requireStatus(list, 200, 'browser-created invite list');
      const listed = await readJson(list, 'browser-created invite list');
      requireArray(listed.items, 'browser-created invite list items');
      if (created.some((item) => !listed.items.some((row) => row.id === item.id && row.email === item.email)) ||
          listed.items.some((row) => row.inviteToken || row.inviteUrl || row.tokenHash)) {
        throw new Error('Persisted invitation metadata or secret omission is incorrect.');
      }

      const csrf = await getCsrf(api, 'csv-' + profile.name + '-cleanup-csrf');
      for (const invite of created) {
        const id = requiredString(invite, 'id', 'browser-created invite');
        const revoked = await api.post('/api/admin/invites/' + encodeURIComponent(id) + '/revoke',
          { headers: { [csrf.headerName]: csrf.token } });
        requireStatus(revoked, 200, 'browser-created invite cleanup');
      }

      evidence.steps.push({
        name: 'csv-' + profile.name + '-journey',
        previewCount: 2,
        duplicateCount: 1,
        postedCount: posts,
        recipientAssociationVerified: true,
        metadataPersistenceVerified: true,
        dismissed: true
      });
      await context.close();
    } catch {
      // Playwright diagnostics can contain DOM or response text. Keep the
      // protected fixture's credentials out of the ordinary evidence/log.
      throw new Error('MBJ-02 real CSV browser journey failed in ' + profile.name + ' at ' + phase + '.');
    } finally {
      await browser.close();
    }
  }
}

async function createInvite(api, csrf, data, stepName) {
  const response = await api.post('/api/admin/invites', {
    data,
    headers: { [csrf.headerName]: csrf.token }
  });
  record(stepName, 'POST', '/api/admin/invites', response.status(), '[invite token redacted]');
  if (response.status() !== 200) {
    const detail = await safeFailureDetail(response);
    throw new Error(`${stepName} returned HTTP ${response.status()}, expected 200${detail ? `: ${detail}` : '.'}`);
  }
  return readJson(response, `${stepName} response`);
}

function extractInviteToken(invite, label) {
  const inviteUrl = requiredString(invite, 'inviteUrl', label);
  let token;
  try {
    token = new URL(inviteUrl, baseURL).searchParams.get('token');
  } catch {
    throw new Error(`${label} has an invalid inviteUrl.`);
  }
  if (!token) {
    throw new Error(`${label} inviteUrl does not contain a token.`);
  }
  return token;
}

function record(name, method, path, status, bodyPreview) {
  evidence.steps.push({
    name,
    method,
    path,
    status,
    ...(bodyPreview ? { bodyPreview } : {})
  });
}

function requireStatus(response, expected, label) {
  if (response.status() !== expected) {
    throw new Error(`${label} returned HTTP ${response.status()}, expected ${expected}.`);
  }
}

function requireEqual(actual, expected, label) {
  if (actual !== expected) {
    throw new Error(`${label} mismatch: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}.`);
  }
}

function requireArray(value, label) {
  if (!Array.isArray(value)) {
    throw new Error(`${label} is not an array.`);
  }
}

function requiredString(value, property, label) {
  const result = value && typeof value === 'object' ? value[property] : undefined;
  if (typeof result !== 'string' || result.length === 0) {
    throw new Error(`${label} is missing required string property '${property}'.`);
  }
  return result;
}

function requiredEnv(name) {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} is required for MBJ-02 invite acceptance.`);
  }
  return value;
}

function requiredSyntheticEmail(name) {
  const value = requiredEnv(name);
  if (!value.toLowerCase().endsWith('@example.test')) {
    throw new Error(`${name} must use the synthetic @example.test domain.`);
  }
  return value;
}

async function readJson(response, label) {
  try {
    return await response.json();
  } catch {
    throw new Error(`${label} is not valid JSON.`);
  }
}

async function safeFailureDetail(response) {
  let text;
  try {
    text = await response.text();
  } catch {
    return '';
  }

  for (const secret of [adminPassword, inviteePassword, crossTenantToken]) {
    if (secret) {
      text = text.split(secret).join('[REDACTED]');
    }
  }
  return text.trim().slice(0, 1000);
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}