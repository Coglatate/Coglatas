import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { instrumentTaskHistory } from './instrument.mjs';
import { normalizeHistory, summarizeAttribution } from './normalize.mjs';
import { markerNames } from './observer.mjs';
import { readServerIngress } from './server-ingress.mjs';
import { summarizeLegacyFailure } from '../stock-shell-stage.mjs';

const epoch = 1_760_000_000_000;
function browserObservation() {
  const rows = markerNames.map((kind, index) => ({ kind, epochMs: epoch + index * 100, route: 'workspaces', document: 1 }));
  rows.splice(3, 0,
    { kind: 'native-send', epochMs: epoch + 242, documentMs: epoch + 240, route: 'workspaces', document: 1, xhr: 1 },
    { kind: 'native-loadend', epochMs: epoch + 246, documentMs: epoch + 245, route: 'workspaces', document: 1, xhr: 1, status: 0 },
    { kind: 'notifications-pageerror', epochMs: epoch + 245 });
  return { attached: true, dropped: 0, rows };
}

function hostRow(event, ms, path, id, status) {
  return JSON.stringify({ EventId: event, Timestamp: new Date(epoch + ms).toISOString(),
    Category: 'Microsoft.AspNetCore.Hosting.Diagnostics',
    State: { Method: 'GET', Path: path, StatusCode: status, QueryString: '?synthetic-secret=do-not-export' },
    Scopes: [{ RequestId: id }],
  });
}

function hostRows() {
  return [hostRow(1, 35, '/app/workspaces', 'opaque-workspace'), hostRow(2, 58, '/app/workspaces', 'opaque-workspace', 200),
    hostRow(1, 410, '/api/notifications', 'opaque-notification'), hostRow(2, 430, '/api/notifications', 'opaque-notification', 200)];
}

test('instrumentation preserves stock line numbers and adds exactly eight fixed markers', () => {
  const source = readFileSync(new URL('../reviewed/app-shell-real-acceptance.mjs', import.meta.url), 'utf8');
  const generated = instrumentTaskHistory(source);
  assert.equal(generated.split('\n').length, source.split('\n').length);
  assert.equal((generated.match(/historyObserver\.mark\(/gu) ?? []).length, 8);
  assert.equal((generated.match(/observeTaskHistory\(dual, origin, taskRoute\)/gu) ?? []).length, 1);
  assert.equal(generated.split('await snapshotLegacyConversation(').length, 2);
  assert.match(generated, /await snapshotLegacyConversation\([^\n]+\) : null; const control = await page\.request\.get/u);
  for (const marker of markerNames) assert.equal(generated.split(`historyObserver.mark('${marker}')`).length, 2);
  assert.throws(() => instrumentTaskHistory(source.replace('await dual.goForward();', 'await dual.reload();')));
});

test('legacy failure receipts retain only bounded statuses and DOM classifications', () => {
  const state = {
    route: 'legacy', picker: 'expected', shell: true, channel: true, heading: false,
    headingVisible: false, loading: true, sessionExpired: false, bodyHidden: false, empty: false,
  };
  const result = summarizeLegacyFailure({ beforeControl: { ...state, url: 'do-not-export' }, detailStatus: 200,
    browserResponses: [{ kind: 'detail', status: 200, url: 'do-not-export' }, { kind: 'messages', status: 'do-not-export' }],
    workspaceMatches: true, expectedTitleInResponse: true, mappedPagePresent: true, expectedTitleInDom: false,
    privatePayload: 'do-not-export',
  });
  assert.deepEqual(result.beforeControl, state);
  assert.equal(result.controlStatus, 200);
  assert.deepEqual(result.browserResponses, [{ kind: 'detail', status: 200 }]);
  assert.doesNotMatch(JSON.stringify(result), /do-not-export/u);
  assert.equal(summarizeLegacyFailure(null), null);
  assert.equal(summarizeLegacyFailure({ beforeControl: { ...state, route: 'untrusted' } }).beforeControl, null);
  assert.equal(summarizeLegacyFailure({ detailStatus: 999 }).controlStatus, null);
});

test('an actual server timing candidate is reported without the server request key', async () => {
  const server = await readServerIngress([...hostRows(), hostRow(1, 242, '/api/notifications', 'opaque-near'),
    hostRow(2, 246, '/api/notifications', 'opaque-near', 200)]);
  const report = normalizeHistory(browserObservation(), server);
  assert.equal(report.status, 'observed');
  assert.equal(report.serverAvailability, 'controls-observed');
  assert.equal(report.connections[0].actionWindow, 'task-start');
  assert.equal(report.connections[0].ingress, 'candidate-ingress-present');
  assert.doesNotMatch(JSON.stringify(report), /opaque-|synthetic-secret|do-not-export|epochMs|documentMs/u);
});

test('missing or invalid server controls leave ingress unassigned', async () => {
  const raw = browserObservation();
  const server = await readServerIngress(hostRows());
  assert.equal(normalizeHistory(raw, server).connections[0].ingress, 'no-candidate-ingress-observed');
  assert.equal(normalizeHistory(raw).serverAvailability, 'not-supplied');
  const partial = normalizeHistory(raw, { ...server, unjoined: 1 });
  assert.equal(partial.serverAvailability, 'incomplete');
  assert.equal(partial.connections[0].ingress, 'unassigned');
  raw.rows.splice(1, 0, { ...raw.rows[0] });
  assert.equal(normalizeHistory(raw, server).connections[0].ingress, 'unassigned');
});

test('the public schema rejects unexpected private fields, route classes and excess events', () => {
  for (const edit of [{ url: 'secret-url' }, { cookie: 'secret-cookie' }, { document: -10 }, { route: 'unknown' }]) {
    const raw = browserObservation();
    Object.assign(raw.rows[0], edit);
    assert.throws(() => normalizeHistory(raw));
  }
  const raw = browserObservation();
  raw.rows = Array.from({ length: 361 }, () => raw.rows[0]);
  assert.throws(() => normalizeHistory(raw));
});

test('receipt exports safely on strict failure and fails closed for missing, invalid or unverified input', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'coglatas-history-schema-'));
  const paths = ['browser.json', 'host.log', 'qualified.json', 'missing.json', 'unsafe.json', 'invalid.json', 'unverified.json']
    .map(name => join(directory, name));
  const [browser, host, qualified, missing, unsafe, invalid, unverified] = paths;
  const result = async path => JSON.parse(await readFile(path, 'utf8'));
  try {
    await writeFile(browser, JSON.stringify(browserObservation()));
    await writeFile(host, hostRows().join('\n'));
    await summarizeAttribution(browser, qualified, host, 'true', 'failed');
    assert.equal((await result(qualified)).strictStatus, 'failed');
    assert.equal((await result(qualified)).ingressAttributionStatus, 'candidate-correlation-available');
    await summarizeAttribution(browser, missing, '', 'true', 'failed');
    assert.equal((await result(missing)).ingressAttributionStatus, 'unqualified');
    await writeFile(unsafe, JSON.stringify({ ...browserObservation(), rawToken: 'never-export' }));
    await summarizeAttribution(unsafe, invalid, host, 'true', 'failed');
    assert.deepEqual((await result(invalid)).observationReasons, ['browser-observation-schema-rejected']);
    assert.doesNotMatch(await readFile(invalid, 'utf8'), /rawToken|never-export/u);
    await summarizeAttribution(browser, unverified, host, 'false', 'failed');
    assert.equal((await result(unverified)).verifiedArtifactIdentity, false);
    assert.deepEqual((await result(unverified)).observationReasons, ['artifact-identity-unverified']);
  } finally {
    for (const path of paths) await unlink(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
    await rmdir(directory);
  }
});
