import assert from 'node:assert/strict';

export const profiles = Object.freeze(['chromium-desktop', 'webkit-narrow']);
export const phases = Object.freeze(['manager', 'manager-open', 'manager-configure', 'manager-issue',
  'manager-issue-actionability', 'manager-issue-command', 'manager-issue-dispatched',
  'manager-issue-dispatched-response', 'manager-issue-dispatched-click',
  'manager-issue-response-observed', 'manager-issue-transport-failed',
  'manager-share', 'manager-share-response', 'manager-share-url', 'manager-share-qr', 'manager-share-dismiss',
  'manager-share-dismiss-click', 'manager-share-dismiss-missing', 'manager-share-dismiss-ambiguous',
  'manager-share-dismiss-hidden', 'manager-share-dismiss-disabled', 'manager-share-dismiss-url', 'manager-share-dismiss-qr',
  'separate-browser-registrations',
  'workspace-survey-authoring', 'workspace-survey-response', 'manager-settings', 'manager-settings-panel',
  'manager-settings-open-enabled', 'manager-settings-open-click', 'manager-settings-share-url-absent',
  'manager-settings-share-qr-absent', 'manager-settings-row-ready', 'manager-settings-edit',
  'manager-settings-save', 'manager-settings-revoke', 'manager-settings-metadata', 'existing-account-login', 'existing-account-reentry',
  'workspace-template-manager-grants', 'workspace-template-source-csrf', 'workspace-template-source-draft',
  'workspace-template-source-publish', 'workspace-template-library-publish', 'workspace-default-template-open',
  'workspace-default-template-read', 'workspace-default-template-mode', 'workspace-default-template-select',
  'workspace-default-template-version', 'workspace-default-template-save-enabled',
  'workspace-default-template-save-actionability', 'workspace-default-template-save-command',
  'workspace-default-template-save-dispatched', 'workspace-default-template-save-request-failed',
  'workspace-default-template-receipt',
  'manager-share-qr-projection', 'manager-share-qr-visible', 'manager-share-qr-decoded']);
const flags = Object.freeze(['fullLinkDenied', 'settingsChanged', 'revokedLinkDenied',
  'metadataPrivacyVerified', 'qrVerified', 'actionDisablementVerified', 'ownSurveysPublishedAndAnswered', 'otherAuthorDenied', 'defaultTemplateProvisioned', 'existingAccountReentered']);
const exactKeys = (value, keys) => {
  assert.ok(value && typeof value === 'object' && !Array.isArray(value));
  assert.deepEqual(Object.keys(value).sort(), [...keys].sort());
};

export function observeManagerIssue(page, path) {
  let phase;
  const matches = request => request.method() === 'POST' && new URL(request.url()).pathname === path;
  const onRequest = request => {
    if (matches(request)) phase ??= 'manager-issue-dispatched';
  };
  const onResponse = response => {
    if (matches(response.request()) && phase !== 'manager-issue-transport-failed') {
      phase = 'manager-issue-response-observed';
    }
  };
  const onFailure = request => {
    if (matches(request)) phase = 'manager-issue-transport-failed';
  };
  page.on('request', onRequest);
  page.on('response', onResponse);
  page.on('requestfailed', onFailure);
  return {
    failurePhase: () => phase,
    stop: () => {
      page.off('request', onRequest);
      page.off('response', onResponse);
      page.off('requestfailed', onFailure);
    },
  };
}

export async function dismissButtonFailurePhase(locator) {
  try {
    return await locator.evaluateAll(buttons => {
      if (buttons.length === 0) return 'manager-share-dismiss-missing';
      if (buttons.length > 1) return 'manager-share-dismiss-ambiguous';
      const [button] = buttons;
      const visibility = button.ownerDocument.defaultView.getComputedStyle(button).visibility;
      if (button.getClientRects().length === 0 || visibility === 'hidden' || visibility === 'collapse') {
        return 'manager-share-dismiss-hidden';
      }
      if (button.matches(':disabled')) return 'manager-share-dismiss-disabled';
      return 'manager-share-dismiss-click';
    });
  } catch {
    return 'manager-share-dismiss-click';
  }
}

export function verifySharedRegistrationReceipt(report, source) {
  assert.match(source, /^[a-f0-9]{40}$/u);
  exactKeys(report, ['schemaVersion', 'sourceSha', 'scope', 'qualification', 'release', 'cases']);
  assert.equal(report.schemaVersion, 1);
  assert.equal(report.sourceSha, source);
  assert.equal(report.scope, 'ISOLATED_SHARED_REGISTRATION_REAL_BROWSER');
  assert.equal(report.qualification, 'BOUNDED_PASS');
  assert.equal(report.release, 'RELEASE_NO_GO');
  assert.ok(Array.isArray(report.cases));
  assert.equal(report.cases.length, profiles.length);
  const names = new Set();
  for (const row of report.cases) {
    exactKeys(row, ['name', 'distinctRegisteredUsers', ...flags]);
    assert.ok(profiles.some(profile => row.name === 'shared-' + profile + '-journey'));
    assert.ok(!names.has(row.name));
    names.add(row.name);
    assert.equal(row.distinctRegisteredUsers, 3);
    for (const flag of flags) assert.equal(row[flag], true);
  }
  return report.cases.length;
}
