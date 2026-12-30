import assert from 'node:assert/strict';

export const profiles = Object.freeze(['chromium-desktop', 'webkit-narrow']);
const transportKinds = Object.freeze({
  'net::ERR_ABORTED': 'aborted',
  'net::ERR_CONNECTION_CLOSED': 'connection-closed',
  'net::ERR_CONNECTION_REFUSED': 'connection-refused',
  'net::ERR_CONNECTION_RESET': 'connection-reset',
  'net::ERR_CONNECTION_TIMED_OUT': 'connection-timeout',
  'net::ERR_EMPTY_RESPONSE': 'empty-response',
  'net::ERR_NETWORK_CHANGED': 'network-changed',
  'net::ERR_TIMED_OUT': 'timeout',
});
const failurePhases = new Set(['manager-issue-transport-failed', 'workspace-default-template-save-request-failed']);

// Never persist a browser error message: only exact known Chromium codes are
// translated to fixed categories, and all other browser output is discarded.
export function transportFailureKind(request) {
  try {
    const error = request.failure()?.errorText;
    return Object.hasOwn(transportKinds, error) ? transportKinds[error] : 'other';
  } catch {
    return 'other';
  }
}

export function validTransportFailure(phase, kind) {
  return failurePhases.has(phase) && (kind === 'other' || Object.values(transportKinds).includes(kind));
}

export function validIssueAbortEvidence(phase, kind, value) {
  return phase === 'manager-issue-transport-failed' && kind === 'aborted' && validAbortEvidence(value, true);
}

function validAbortEvidence(value, allowPanel) {
  if (!value || typeof value !== 'object') return false;
  const keys = Object.keys(value);
  return keys.every(key => ['responseObserved', 'mainFrameNavigated', 'panel',
    'componentPresentAfterAbort', 'accessReadDispatchedBeforeAbort',
    'hostDetachReportedBeforeAbort', 'inFlightAccessReadAtDispatch'].includes(key)) &&
    keys.includes('responseObserved') && typeof value.responseObserved === 'boolean' &&
    keys.includes('mainFrameNavigated') && typeof value.mainFrameNavigated === 'boolean' &&
    (!keys.includes('panel') || (allowPanel && ['absent', 'manage-opener', 'other'].includes(value.panel))) &&
    (!keys.includes('componentPresentAfterAbort') || (allowPanel && keys.includes('panel') &&
      typeof value.componentPresentAfterAbort === 'boolean' &&
      (value.componentPresentAfterAbort || value.panel === 'absent'))) &&
    (!keys.includes('accessReadDispatchedBeforeAbort') || typeof value.accessReadDispatchedBeforeAbort === 'boolean') &&
    (!keys.includes('hostDetachReportedBeforeAbort') || typeof value.hostDetachReportedBeforeAbort === 'boolean') &&
    (!keys.includes('inFlightAccessReadAtDispatch') ||
      ['none', 'pending', 'settled', 'mixed', 'overflow'].includes(value.inFlightAccessReadAtDispatch));
}

export function validTemplateSaveAbortEvidence(phase, kind, value) {
  return phase === 'workspace-default-template-save-request-failed' && kind === 'aborted' &&
    validAbortEvidence(value, false);
}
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

export function observeManagerIssue(page, path, hostDetachReported, origin) {
  const accessPath = path.replace(/\/registration-links$/u, '/members/management/options');
  return observeMutation(page, { method: 'POST', path, samplePanel: true,
    matchesAccessRead: url => url.pathname === accessPath && !url.search && (!origin || url.origin === origin),
    hostDetachReported });
}

export function observeTemplateSave(page, { path, workspaceId, hostDetachReported, onDispatch, onTransportFailure }) {
  const matchesAccessRead = url => url.pathname === '/api/v1/core/forms/workspace-access' &&
    url.searchParams.getAll('workspaceId').length === 1 && url.searchParams.get('workspaceId') === workspaceId &&
    url.searchParams.getAll('templateManagement').length === 1 && url.searchParams.get('templateManagement') === 'true';
  return observeMutation(page, { method: 'PUT', path, matchesAccessRead, hostDetachReported, onDispatch, onTransportFailure });
}

function observeMutation(page, { method, path, samplePanel = false, matchesAccessRead, hostDetachReported, onDispatch, onTransportFailure }) {
  let phase;
  let failureKind;
  let abortEvidence;
  let shareAccessEvidence;
  let mainFrameEpoch = 0;
  let accessReadEpoch = 0;
  const accessReads = new Set();
  const overflowReads = new WeakSet();
  let overflowCount = 0;
  const dispatchEpochs = new WeakMap();
  const observedResponses = new WeakSet();
  const matches = request => request.method() === method && new URL(request.url()).pathname === path;
  const onRequest = request => {
    if (matchesAccessRead && request.method() === 'GET' && matchesAccessRead(new URL(request.url()))) {
      accessReadEpoch++;
      if (shareAccessEvidence) {
        // These flags describe Playwright delivery order, not application causality.
        const detached = hostDetachReported?.();
        if (detached === false) shareAccessEvidence.dispatchedBeforeDetachReport = true;
        else if (detached === true) shareAccessEvidence.dispatchedAfterDetachReport = true;
        else shareAccessEvidence.dispatchedWithUnknownDetachState = true;
      }
      if (accessReads.size < 8) accessReads.add(request);
      else {
        overflowReads.add(request);
        overflowCount++;
      }
    }
    if (matches(request)) {
      dispatchEpochs.set(request, { mainFrameEpoch, accessReadEpoch, reads: [...accessReads], overflow: overflowCount > 0 });
      phase ??= 'manager-issue-dispatched';
      onDispatch?.();
    }
  };
  const onResponse = response => {
    const request = response.request();
    if (matches(request)) {
      observedResponses.add(request);
      if (phase !== 'manager-issue-transport-failed') phase = 'manager-issue-response-observed';
    }
  };
  const onNavigation = frame => {
    if (frame === page.mainFrame()) mainFrameEpoch++;
  };
  const onAccessSettlement = request => {
    accessReads.delete(request);
    if (overflowReads.delete(request)) overflowCount--;
  };
  const onFailure = request => {
    onAccessSettlement(request);
    if (matches(request)) {
      phase = 'manager-issue-transport-failed';
      failureKind = transportFailureKind(request);
      abortEvidence = undefined;
      if (failureKind === 'aborted' && dispatchEpochs.has(request)) {
        const dispatch = dispatchEpochs.get(request);
        const evidence = {
          responseObserved: observedResponses.has(request),
          mainFrameNavigated: dispatch.mainFrameEpoch !== mainFrameEpoch,
        };
        // Browser event order can bracket a recheck, but cannot establish why it ran or what it returned.
        if (matchesAccessRead) {
          evidence.accessReadDispatchedBeforeAbort = dispatch.accessReadEpoch !== accessReadEpoch;
          const pending = dispatch.reads.filter(read => accessReads.has(read)).length;
          evidence.inFlightAccessReadAtDispatch = dispatch.overflow ? 'overflow' :
            dispatch.reads.length === 0 ? 'none' : pending === 0 ? 'settled' :
              pending === dispatch.reads.length ? 'pending' : 'mixed';
        }
        const detached = hostDetachReported?.();
        if (typeof detached === 'boolean') evidence.hostDetachReportedBeforeAbort = detached;
        abortEvidence = evidence;
        // Sample opportunistically while the existing action settles. Never wait for this
        // diagnostic on the failure path or publish data from the document.
        if (samplePanel) void sampleIssuePanel(page, evidence);
      }
      onTransportFailure?.(failureKind, abortEvidence);
    }
  };
  page.on('request', onRequest);
  page.on('response', onResponse);
  page.on('requestfailed', onFailure);
  if (matchesAccessRead) page.on('requestfinished', onAccessSettlement);
  page.on('framenavigated', onNavigation);
  return {
    failurePhase: () => phase,
    failureKind: () => failureKind,
    abortEvidence: () => abortEvidence && { ...abortEvidence },
    beginShareAccessObservation: () => {
      shareAccessEvidence = {
        pendingAtUrlProjection: accessReads.size > 0 || overflowCount > 0,
        dispatchedBeforeDetachReport: false,
        dispatchedAfterDetachReport: false,
        dispatchedWithUnknownDetachState: false,
      };
    },
    shareAccessEvidence: () => shareAccessEvidence && { ...shareAccessEvidence },
    stop: () => {
      page.off('request', onRequest);
      page.off('response', onResponse);
      page.off('requestfailed', onFailure);
      if (matchesAccessRead) page.off('requestfinished', onAccessSettlement);
      page.off('framenavigated', onNavigation);
    },
  };
}

export async function observeHostDetach(page, target) {
  const binding = '__sharedRegistrationHostDetached_' + target.replaceAll('-', '_');
  let generation = 0;
  let detached;
  let handle;
  try {
    await page.exposeBinding(binding, ({ frame }, reportedGeneration) => {
      // This compares delivery order of Playwright signals.
      if (frame === page.mainFrame() && reportedGeneration === generation) detached = true;
    });
  } catch {
    return undefined;
  }
  const stop = () => {
    const prior = handle;
    handle = undefined;
    if (prior) void prior.evaluate(observation => observation?.stop()).catch(() => {}).finally(() =>
      prior.dispose().catch(() => {}));
  };
  return {
    reported: () => detached,
    async sampleSharePanel() {
      try {
        return await handle?.evaluate(observation => {
          if (!observation) return undefined;
          const current = document.querySelector('app-shared-registration-links');
          const host = observation.host.isConnected ? 'original-intact' : 'original-detached';
          const panel = current?.querySelector('[data-testid="shared-registration-links"]');
          let state = 'absent';
          if (panel) {
            if (panel.querySelector('[data-testid="shared-registration-url"]')) state = 'issued';
            else if (panel.querySelector('[data-testid="shared-registration-open"]')) state = 'manage-opener';
            else if (panel.querySelector('[role="alert"]')) state = 'unavailable';
            else if (panel.querySelector('[role="status"]')) state = 'working';
            else state = 'other';
          }
          return { host, panel: state };
        });
      } catch {
        return undefined;
      }
    },
    async arm() {
      stop();
      detached = undefined;
      generation++;
      try {
        handle = await page.evaluateHandle(({ binding, generation, target }) => {
          const host = document.querySelector(target);
          if (!host) return null;
          const observer = new MutationObserver(() => {
            if (host.isConnected) return;
            observer.disconnect();
            void window[binding](generation).catch(() => {});
          });
          observer.observe(document, { childList: true, subtree: true });
          return { host, stop: () => observer.disconnect() };
        }, { binding, generation, target });
        const isArmed = await handle.evaluate(observation => observation !== null);
        if (isArmed) detached ??= false;
      } catch {
        stop();
      }
    },
    stop,
  };
}

async function sampleIssuePanel(page, evidence) {
  try {
    // This describes the DOM when evaluation ran, which may be after another render.
    const sample = await page.evaluate(() => {
      const panel = document.querySelector('[data-testid="shared-registration-links"]');
      return {
        componentPresentAfterAbort: document.querySelector('app-shared-registration-links') !== null,
        panel: !panel ? 'absent' : panel.querySelector('[data-testid="shared-registration-open"]') ? 'manage-opener' : 'other',
      };
    });
    evidence.panel = sample.panel;
    evidence.componentPresentAfterAbort = sample.componentPresentAfterAbort;
  } catch {
    // The failure can destroy the browser document before the sample is available.
  }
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

const dismissFailurePhases = new Set(['click', 'missing', 'ambiguous', 'hidden', 'disabled']
  .map(state => 'manager-share-dismiss-' + state));

export function validDismissEvidence(phase, value) {
  return dismissFailurePhases.has(phase) && value && typeof value === 'object' &&
    Object.keys(value).length === 3 && ['before', 'trustedClick', 'after'].every(key => Object.hasOwn(value, key)) &&
    ['missing', 'one', 'multiple'].includes(value.before) && typeof value.trustedClick === 'boolean' &&
    ['panel-absent', 'manage-opener', 'share-present', 'panel-other'].includes(value.after);
}

function isShareAccessFailurePhase(phase) {
  return dismissFailurePhases.has(phase) || ['manager-share-qr-visible', 'manager-share-qr-decoded',
    'manager-share-dismiss-url', 'manager-share-dismiss-qr'].includes(phase);
}

export function isSharePanelFailurePhase(phase) {
  return phase === 'manager-share-url' || phase === 'manager-share-qr-projection' || isShareAccessFailurePhase(phase);
}

export function validSharePanelEvidence(phase, value) {
  return isSharePanelFailurePhase(phase) && value && typeof value === 'object' &&
    Object.keys(value).length === 2 && Object.hasOwn(value, 'host') && Object.hasOwn(value, 'panel') &&
    ['original-intact', 'original-detached'].includes(value.host) &&
    ['absent', 'issued', 'manage-opener', 'unavailable', 'working', 'other'].includes(value.panel);
}

export function validShareAccessEvidence(phase, value) {
  const keys = ['pendingAtUrlProjection', 'dispatchedBeforeDetachReport', 'dispatchedAfterDetachReport',
    'dispatchedWithUnknownDetachState'];
  return isShareAccessFailurePhase(phase) &&
    value && typeof value === 'object' && Object.keys(value).length === keys.length &&
    keys.every(key => Object.hasOwn(value, key) && typeof value[key] === 'boolean');
}

export async function observeDismissClick(page) {
  try {
    return await page.evaluateHandle(() => {
      const panelSelector = '[data-testid="shared-registration-links"]';
      const dismissSelector = '[data-testid="shared-registration-dismiss"]';
      const matches = document.querySelectorAll(panelSelector + ' ' + dismissSelector).length;
      const before = matches === 0 ? 'missing' : matches === 1 ? 'one' : 'multiple';
      let trustedClick = false;
      const capture = event => {
        if (event.isTrusted && event.target instanceof Element &&
            event.target.closest(dismissSelector)?.closest(panelSelector)) trustedClick = true;
      };
      document.addEventListener('click', capture, true);
      return {
        read() {
          const panel = document.querySelector(panelSelector);
          let after = 'panel-absent';
          if (panel) {
            if (panel.querySelector('[data-testid="shared-registration-url"]')) after = 'share-present';
            else if (panel.querySelector('[data-testid="shared-registration-open"]')) after = 'manage-opener';
            else after = 'panel-other';
          }
          return { before, trustedClick, after };
        },
        stop() { document.removeEventListener('click', capture, true); },
      };
    });
  } catch {
    return undefined;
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
