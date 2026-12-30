import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { dismissButtonFailurePhase, observeDismissClick, observeHostDetach, observeManagerIssue, observeTemplateSave, phases, profiles, transportFailureKind,
  validDismissEvidence, validShareAccessEvidence, validSharePanelEvidence, validIssueAbortEvidence, validTemplateSaveAbortEvidence, validTransportFailure,
  verifySharedRegistrationReceipt } from './shared-registration-browser-evidence.mjs';
import { runInNewContext } from 'node:vm';

const sha = 'a'.repeat(40);
function fixture() {
  return { schemaVersion: 1, sourceSha: sha, scope: 'ISOLATED_SHARED_REGISTRATION_REAL_BROWSER',
    qualification: 'BOUNDED_PASS', release: 'RELEASE_NO_GO', cases: profiles.map(profile => ({
      name: 'shared-' + profile + '-journey', distinctRegisteredUsers: 3, fullLinkDenied: true,
      settingsChanged: true, revokedLinkDenied: true, metadataPrivacyVerified: true, qrVerified: true,
      actionDisablementVerified: true, ownSurveysPublishedAndAnswered: true, otherAuthorDenied: true, defaultTemplateProvisioned: true, existingAccountReentered: true,
    })) };
}
test('requires two exact independent browser profile receipts on the same revision', () => {
  assert.equal(verifySharedRegistrationReceipt(fixture(), sha), 2);
});

test('host receipt admits every literal browser checkpoint', () => {
  const journey = readFileSync(new URL('./shared-registration-journey.mjs', import.meta.url), 'utf8');
  const checkpoints = [...journey.matchAll(/checkpoint\('([a-z-]+)'\)/gu)].map(match => match[1]);
  assert.ok(checkpoints.length > 0);
  assert.deepEqual([...new Set(checkpoints.filter(phase => !phases.includes(phase)))], []);
});
test('missing, duplicated, false, stale and unknown evidence cannot pass', () => {
  for (const mutate of [
    r => r.cases.pop(), r => { r.cases[1] = r.cases[0]; },
    r => { r.cases[0].distinctRegisteredUsers = 2; }, r => { r.cases[0].fullLinkDenied = false; },
    r => { r.cases[1].actionDisablementVerified = false; }, r => { r.cases[0].qrVerified = false; },
    r => { r.cases[0].ownSurveysPublishedAndAnswered = false; }, r => { r.cases[1].otherAuthorDenied = false; },
    r => { r.cases[1].defaultTemplateProvisioned = false; },
    r => { r.sourceSha = 'b'.repeat(40); }, r => { r.qualification = 'INCOMPLETE'; },
    r => { r.cases[0].token = 'synthetic-unexpected'; }, r => { r.cases[1].name = 'unexpected-profile'; },
    r => { r.release = 'GO'; },
  ]) {
    const report = fixture();
    mutate(report);
    assert.throws(() => verifySharedRegistrationReceipt(report, sha));
  }
});

test('reports only fixed dismiss-button observations after a failed click', async () => {
  const button = ({ disabled = false, visibility = 'visible', hasRect = true } = {}) => ({
    matches: () => disabled,
    getClientRects: () => ({ length: Number(hasRect) }),
    ownerDocument: { defaultView: { getComputedStyle: () => ({ visibility }) } },
  });
  for (const [nodes, suffix] of [
    [[], 'missing'], [[button(), button()], 'ambiguous'], [[button({ hasRect: false })], 'hidden'],
    [[button({ visibility: 'hidden' })], 'hidden'], [[button({ disabled: true })], 'disabled'], [[button()], 'click'],
  ]) {
    const phase = await dismissButtonFailurePhase({ evaluateAll: inspect => inspect(nodes) });
    assert.equal(phase, 'manager-share-dismiss-' + suffix);
    assert.ok(phases.includes(phase));
  }
  const unavailable = { evaluateAll: () => Promise.reject(new Error('PRIVATE_PATH')) };
  assert.equal(await dismissButtonFailurePhase(unavailable), 'manager-share-dismiss-click');
});

test('keeps click evidence when the share controls disappear before failure sampling', async () => {
  const panelSelector = '[data-testid="shared-registration-links"]';
  const dismissSelector = '[data-testid="shared-registration-dismiss"]';
  const openerSelector = '[data-testid="shared-registration-open"]';
  const shareSelector = '[data-testid="shared-registration-url"]';
  let rendered = shareSelector;
  let capture;
  const panel = { querySelector: selector => selector === rendered ? {} : null };
  class Element {
    closest(selector) {
      if (selector === panelSelector || selector === dismissSelector) return this;
      return null;
    }
  }
  const document = {
    querySelector: selector => selector === panelSelector && rendered ? panel : null,
    querySelectorAll: selector => selector === panelSelector + ' ' + dismissSelector ? [{}] : [],
    addEventListener: (_, listener) => { capture = listener; },
    removeEventListener: (_, listener) => { if (capture === listener) capture = undefined; },
  };
  const observer = await observeDismissClick({
    evaluateHandle: callback => runInNewContext('(' + callback.toString() + ')()', { Element, document }),
  });
  capture({ isTrusted: false, target: new Element() });
  assert.equal(observer.read().trustedClick, false);
  capture({ isTrusted: true, target: new Element() });
  rendered = openerSelector;
  assert.deepEqual({ ...observer.read() }, { before: 'one', trustedClick: true, after: 'manage-opener' });
  rendered = null;
  assert.equal(observer.read().after, 'panel-absent');
  observer.stop();
  assert.equal(capture, undefined);
});

test('accepts only the bounded dismiss evidence shape on a dismiss click failure', () => {
  const phase = 'manager-share-dismiss-missing';
  const evidence = { before: 'one', trustedClick: false, after: 'panel-absent' };
  assert.ok(validDismissEvidence(phase, evidence));
  assert.ok(!validDismissEvidence('manager-share-url', evidence));
  for (const invalid of [{ ...evidence, url: 'private' }, { ...evidence, before: 1 },
    { ...evidence, trustedClick: 'false' }, { ...evidence, after: 'private' }, null]) {
    assert.ok(!validDismissEvidence(phase, invalid));
  }
});

test('separates dispatched, response-observed and failed manager issue requests', () => {
  const page = new EventEmitter();
  const path = '/api/workspaces/synthetic/registration-links';
  const request = { method: () => 'POST', url: () => 'http://localhost' + path,
    failure: () => ({ errorText: 'net::ERR_CONNECTION_RESET' }) };
  const unrelated = { method: () => 'GET', url: request.url };
  const observer = observeManagerIssue(page, path);

  page.emit('response', { request: () => unrelated });
  assert.equal(observer.failurePhase(), undefined);
  page.emit('request', request);
  assert.equal(observer.failurePhase(), 'manager-issue-dispatched');
  page.emit('response', { request: () => request });
  assert.equal(observer.failurePhase(), 'manager-issue-response-observed');
  page.emit('requestfailed', request);
  assert.equal(observer.failurePhase(), 'manager-issue-transport-failed');
  assert.equal(observer.failureKind(), 'connection-reset');
  assert.equal(observer.abortEvidence(), undefined);
  observer.stop();
  for (const event of ['request', 'response', 'requestfailed', 'framenavigated']) {
    assert.equal(page.listenerCount(event), 0);
  }
});

test('bounds exact share access requests from URL projection through QR and dismiss assertions', () => {
  const page = new EventEmitter();
  const origin = 'http://localhost';
  const path = '/api/workspaces/synthetic/registration-links';
  const accessUrl = origin + '/api/workspaces/synthetic/members/management/options';
  const read = { method: () => 'GET', url: () => accessUrl };
  let detached = false;
  const observer = observeManagerIssue(page, path, () => detached, origin);

  assert.equal(observer.shareAccessEvidence(), undefined);
  page.emit('request', read);
  observer.beginShareAccessObservation();
  const initial = { pendingAtUrlProjection: true, dispatchedBeforeDetachReport: false,
    dispatchedAfterDetachReport: false, dispatchedWithUnknownDetachState: false };
  assert.deepEqual(observer.shareAccessEvidence(), initial);
  page.emit('requestfinished', read);
  for (const unrelated of [
    { ...read, method: () => 'POST' },
    { ...read, url: () => accessUrl + '?userId=private' },
    { ...read, url: () => accessUrl.replace('synthetic', 'private-workspace') },
    { ...read, url: () => accessUrl.replace(origin, 'https://private.example.test') },
  ]) page.emit('request', unrelated);
  assert.deepEqual(observer.shareAccessEvidence(), initial);

  page.emit('request', read);
  const qrSnapshot = observer.shareAccessEvidence();
  assert.deepEqual(qrSnapshot, { ...initial, dispatchedBeforeDetachReport: true });
  detached = true;
  page.emit('request', { ...read });
  detached = undefined;
  page.emit('request', { ...read });
  observer.stop();
  assert.deepEqual(qrSnapshot, { ...initial, dispatchedBeforeDetachReport: true });
  const evidence = observer.shareAccessEvidence();
  assert.deepEqual(evidence, { pendingAtUrlProjection: true, dispatchedBeforeDetachReport: true,
    dispatchedAfterDetachReport: true, dispatchedWithUnknownDetachState: true });
  for (const phase of ['manager-share-qr-visible', 'manager-share-qr-decoded',
    'manager-share-dismiss-missing', 'manager-share-dismiss-ambiguous', 'manager-share-dismiss-hidden',
    'manager-share-dismiss-disabled', 'manager-share-dismiss-url', 'manager-share-dismiss-qr'])
    assert.equal(validShareAccessEvidence(phase, evidence), true);
  assert.equal(validShareAccessEvidence('manager-share-url', evidence), false);
  assert.equal(validShareAccessEvidence('manager-settings-row-ready', evidence), false);
  assert.equal(validShareAccessEvidence('manager-share-qr-visible', { ...evidence, url: accessUrl }), false);
  assert.equal(validShareAccessEvidence('manager-share-qr-visible', { ...evidence, pendingAtUrlProjection: accessUrl }), false);
  for (const event of ['request', 'requestfinished', 'requestfailed', 'response', 'framenavigated'])
    assert.equal(page.listenerCount(event), 0);
});

test('records headers and main-frame navigation for the aborted request without waiting on the panel', async () => {
  const page = new EventEmitter();
  const mainFrame = {};
  page.mainFrame = () => mainFrame;
  const opener = {};
  const panel = { querySelector: selector => selector === '[data-testid="shared-registration-open"]' ? opener : null };
  let renderedPanel = panel;
  const document = {
    querySelector: selector => selector === 'app-shared-registration-links' ? {} :
      selector === '[data-testid="shared-registration-links"]' ? renderedPanel : null,
  };
  let completePanelSample;
  page.evaluate = callback => new Promise(resolve => {
    completePanelSample = () => resolve(runInNewContext('(' + callback.toString() + ')()', { document }));
  });
  const path = '/api/workspaces/synthetic/registration-links';
  const request = { method: () => 'POST', url: () => 'http://localhost' + path,
    failure: () => ({ errorText: 'net::ERR_ABORTED' }) };
  let detached = false;
  const observer = observeManagerIssue(page, path, () => detached);
  const accessRead = { method: () => 'GET',
    url: () => 'http://localhost/api/workspaces/synthetic/members/management/options' };

  page.emit('framenavigated', mainFrame);
  page.emit('request', accessRead);
  page.emit('request', request);
  page.emit('request', { ...accessRead, url: () => accessRead.url().replace('synthetic', 'other') });
  page.emit('response', { request: () => ({ ...request }) });
  page.emit('framenavigated', {});
  page.emit('requestfailed', request);
  const withoutAccessRead = { responseObserved: false, mainFrameNavigated: false, accessReadDispatchedBeforeAbort: false,
    inFlightAccessReadAtDispatch: 'pending', hostDetachReportedBeforeAbort: false };
  assert.deepEqual(observer.abortEvidence(), withoutAccessRead);
  page.emit('requestfinished', accessRead);
  detached = true;
  completePanelSample();
  await Promise.resolve();
  assert.deepEqual(observer.abortEvidence(), {
    ...withoutAccessRead, panel: 'manage-opener', componentPresentAfterAbort: true,
  });

  const other = { ...request };
  page.emit('request', accessRead);
  page.emit('request', other);
  page.emit('requestfinished', accessRead);
  page.emit('request', { ...accessRead });
  page.emit('response', { request: () => other });
  page.emit('framenavigated', mainFrame);
  page.emit('requestfailed', other);
  const snapshot = observer.abortEvidence();
  const withAccessRead = { responseObserved: true, mainFrameNavigated: true, accessReadDispatchedBeforeAbort: true,
    inFlightAccessReadAtDispatch: 'settled', hostDetachReportedBeforeAbort: true };
  assert.deepEqual(snapshot, withAccessRead);
  renderedPanel = null;
  completePanelSample();
  await Promise.resolve();
  assert.deepEqual(snapshot, withAccessRead);
  assert.deepEqual(observer.abortEvidence(), { ...snapshot, panel: 'absent', componentPresentAfterAbort: true });
  observer.stop();
});

test('reports a detach only from the observed generation and main frame', async () => {
  const mainFrame = {};
  let report;
  let generation;
  let disconnects = 0;
  const page = {
    mainFrame: () => mainFrame,
    async exposeBinding(_name, callback) { report = callback; },
    async evaluateHandle(_callback, options) {
      generation = options.generation;
      const observer = { stop: () => disconnects++ };
      return { evaluate: async callback => callback(observer), dispose: async () => {} };
    },
  };
  const observation = await observeHostDetach(page, 'app-shared-registration-links');
  assert.equal(observation.reported(), undefined);
  await observation.arm();
  const firstGeneration = generation;
  await observation.arm();
  assert.equal(disconnects, 1);
  report({ frame: mainFrame }, firstGeneration);
  report({ frame: {} }, generation);
  assert.equal(observation.reported(), false);
  report({ frame: mainFrame }, generation);
  assert.equal(observation.reported(), true);
  observation.stop();
  assert.equal(disconnects, 2);
});

test('samples the original share host and allowlists only fixed failure categories', async () => {
  const original = { isConnected: true };
  const markers = new Set();
  const current = { querySelector: () => ({ querySelector: selector => markers.has(selector) ? {} : null }) };
  const document = { querySelector: () => current };
  const captured = { host: original, stop() {} };
  const page = {
    async exposeBinding() {},
    async evaluateHandle() {
      return {
        evaluate: async callback => runInNewContext('(' + callback.toString() + ')(captured)', { captured, document }),
        dispose: async () => {},
      };
    },
  };
  const observation = await observeHostDetach(page, 'app-shared-registration-links');
  await observation.arm();
  markers.add('[data-testid="shared-registration-open"]');
  const intact = await observation.sampleSharePanel();
  assert.equal(intact.host, 'original-intact');
  assert.equal(intact.panel, 'manage-opener');
  original.isConnected = false;
  markers.clear();
  markers.add('[role="status"]');
  const detached = await observation.sampleSharePanel();
  assert.equal(detached.host, 'original-detached');
  assert.equal(detached.panel, 'working');
  markers.add('[role="alert"]');
  assert.equal((await observation.sampleSharePanel()).panel, 'unavailable');
  assert.ok(validSharePanelEvidence('manager-share-url', detached));
  assert.ok(validSharePanelEvidence('manager-share-dismiss-missing', detached));
  assert.ok(!validSharePanelEvidence('manager-settings-row-ready', detached));
  assert.ok(!validSharePanelEvidence('manager-share-url', { ...detached, panel: 'private' }));
  assert.ok(!validSharePanelEvidence('manager-share-url', { ...detached, detail: 'private' }));
  observation.stop();
});

test('admits abort evidence only for exact flags and a bounded optional panel state', () => {
  const phase = 'manager-issue-transport-failed';
  const flags = { responseObserved: false, mainFrameNavigated: true };
  assert.ok(validIssueAbortEvidence(phase, 'aborted', flags));
  assert.ok(validIssueAbortEvidence(phase, 'aborted', { ...flags, panel: 'absent' }));
  assert.ok(validIssueAbortEvidence(phase, 'aborted', { ...flags, panel: 'absent',
    componentPresentAfterAbort: false, accessReadDispatchedBeforeAbort: true }));
  assert.ok(validIssueAbortEvidence(phase, 'aborted', { ...flags,
    hostDetachReportedBeforeAbort: true, inFlightAccessReadAtDispatch: 'settled' }));
  assert.ok(!validIssueAbortEvidence(phase, 'connection-reset', flags));
  assert.ok(!validIssueAbortEvidence('workspace-default-template-save-request-failed', 'aborted', flags));
  for (const invalid of [{ ...flags, responseObserved: 'false' }, { ...flags, panel: 'private' },
    { ...flags, url: 'private' }, { ...flags, hostDetachReportedBeforeAbort: 'false' },
    { ...flags, inFlightAccessReadAtDispatch: 'private' }, { ...flags, accessReadDispatchedBeforeAbort: 'false' },
    { ...flags, componentPresentAfterAbort: true }, { ...flags, componentPresentAfterAbort: false, panel: 'other' },
    { responseObserved: false }, undefined]) {
    assert.ok(!validIssueAbortEvidence(phase, 'aborted', invalid));
  }
});

test('records a template save abort and exact management access read', () => {
  const page = new EventEmitter();
  const mainFrame = {};
  page.mainFrame = () => mainFrame;
  const path = '/api/v1/core/forms/survey-template-defaults/workspace/synthetic';
  let dispatchCount = 0;
  const failureRecords = [];
  const observer = observeTemplateSave(page, {
    path, workspaceId: 'synthetic', hostDetachReported: () => true,
    onDispatch: () => dispatchCount++,
    onTransportFailure: (kind, evidence) => failureRecords.push({ kind, evidence }),
  });
  const put = { method: () => 'PUT', url: () => 'http://localhost' + path,
    failure: () => ({ errorText: 'net::ERR_ABORTED' }) };
  for (const other of [{ ...put, method: () => 'GET' }, { ...put, url: () => put.url() + '/other' }]) {
    page.emit('request', other);
    page.emit('response', { request: () => other });
    page.emit('requestfailed', other);
  }
  const access = { method: () => 'GET', url: () =>
    'http://localhost/api/v1/core/forms/workspace-access?workspaceId=synthetic&templateManagement=true' };
  page.emit('request', access);
  page.emit('request', put);
  page.emit('request', { ...access, url: () => access.url().replace('synthetic', 'other') });
  page.emit('request', { ...access, url: () => access.url().replace('true', 'false') });
  page.emit('requestfinished', access);
  page.emit('response', { request: () => put });
  page.emit('framenavigated', mainFrame);
  page.emit('requestfailed', put);
  observer.stop();
  const evidence = { responseObserved: true, mainFrameNavigated: true, accessReadDispatchedBeforeAbort: false,
    hostDetachReportedBeforeAbort: true, inFlightAccessReadAtDispatch: 'settled' };
  const phase = 'workspace-default-template-save-request-failed';
  assert.equal(dispatchCount, 1);
  assert.deepEqual(failureRecords, [{ kind: 'aborted', evidence }]);
  assert.ok(validTemplateSaveAbortEvidence(phase, 'aborted', evidence));
  assert.ok(!validTemplateSaveAbortEvidence(phase, 'aborted', { ...evidence, panel: 'absent' }));
  assert.ok(validTemplateSaveAbortEvidence(phase, 'aborted', { responseObserved: false, mainFrameNavigated: false }));
  assert.ok(!validTemplateSaveAbortEvidence(phase, 'aborted', { ...evidence, inFlightAccessReadAtDispatch: 'private' }));
  assert.ok(!validTemplateSaveAbortEvidence(phase, 'other', evidence));
  assert.ok(!validTemplateSaveAbortEvidence('manager-issue-transport-failed', 'aborted', evidence));
});

test('retains only an allowlisted transport category for the matching failure phase', () => {
  for (const [errorText, expected] of [
    ['net::ERR_ABORTED', 'aborted'], ['net::ERR_CONNECTION_CLOSED', 'connection-closed'],
    ['net::ERR_CONNECTION_REFUSED', 'connection-refused'], ['net::ERR_CONNECTION_RESET', 'connection-reset'],
    ['net::ERR_CONNECTION_TIMED_OUT', 'connection-timeout'], ['net::ERR_EMPTY_RESPONSE', 'empty-response'],
    ['net::ERR_NETWORK_CHANGED', 'network-changed'], ['net::ERR_TIMED_OUT', 'timeout'],
    ['PRIVATE_URL?token=secret', 'other'], ['net::ERR_ABORTED PRIVATE', 'other'], [null, 'other'],
  ]) {
    const kind = transportFailureKind({ failure: () => ({ errorText }) });
    assert.equal(kind, expected);
    assert.equal(validTransportFailure('manager-issue-transport-failed', kind), true);
    assert.equal(validTransportFailure('workspace-default-template-save-request-failed', kind), true);
    assert.equal(validTransportFailure('manager-share', kind), false);
  }
  assert.equal(transportFailureKind({ failure: () => { throw new Error('PRIVATE'); } }), 'other');
  assert.equal(transportFailureKind({ failure: () => null }), 'other');
  assert.equal(validTransportFailure('manager-issue-transport-failed', 'PRIVATE'), false);
});
