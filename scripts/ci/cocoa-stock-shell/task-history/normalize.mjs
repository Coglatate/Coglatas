import assert from 'node:assert/strict';
import { createReadStream } from 'node:fs';
import { lstat, readFile, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readServerIngress } from './server-ingress.mjs';
import { markerNames } from './observer.mjs';

const browserKinds = new Set([...markerNames, 'document-start', 'page-hide', 'page-show', 'native-send', 'native-error',
  'native-abort', 'native-load', 'native-loadend', 'window-error', 'window-rejection', 'frame-navigation',
  'browser-request', 'browser-response', 'browser-failed', 'notifications-pageerror']);
const routes = new Set(['workspaces', 'task', 'conversation', 'notification', 'other']);
const rowKeys = new Set(['kind', 'epochMs', 'documentMs', 'route', 'document', 'xhr', 'request', 'status', 'persisted', 'canceled']);
const maxRows = 360;
const clockAllowanceMs = 15;
const safeOrdinal = value => Number.isSafeInteger(value) && value > 0;
const exactSource = '9bee4eda2e3226f9437de23df19cba543d31b373';
const exactTree = 'e812190d0dbd7ab99a3ab11edec6bcb911c73ee6';

function admittedRows(raw) {
  assert.ok(raw && typeof raw.attached === 'boolean' && Number.isSafeInteger(raw.dropped) && raw.dropped >= 0);
  assert.deepEqual(Object.keys(raw).sort(), ['attached', 'dropped', 'rows']);
  assert.ok(Array.isArray(raw.rows) && raw.rows.length <= maxRows);
  for (const row of raw.rows) {
    assert.ok(row && Object.keys(row).every(key => rowKeys.has(key)));
    assert.ok(browserKinds.has(row.kind) && safeOrdinal(row.epochMs));
    if (row.documentMs !== undefined) assert.ok(safeOrdinal(row.documentMs));
    if (row.route !== undefined) assert.ok(routes.has(row.route));
    if (row.document !== undefined && row.document !== null) assert.ok(safeOrdinal(row.document));
    for (const name of ['request', 'xhr']) if (row[name] !== undefined) assert.ok(safeOrdinal(row[name]));
    if (row.status !== undefined) assert.ok(Number.isSafeInteger(row.status) && row.status >= 0 && row.status <= 599);
    for (const name of ['persisted', 'canceled']) if (row[name] !== undefined) assert.equal(typeof row[name], 'boolean');
  }
  return raw.rows;
}

export function normalizeHistory(raw, server) {
  const recorded = admittedRows(raw);
  const actual = recorded.filter(row => markerNames.includes(row.kind));
  const summary = { schemaVersion: 1, scope: 'Cocoa stock Task-history attribution', stockResult: 'separate',
    status: 'incomplete', clockAllowanceMs, observerAttached: raw.attached, droppedInWindow: raw.dropped,
    observationReasons: [], actions: [], browser: [], server: [], connections: [] };
  if (!raw.attached) summary.observationReasons.push('observer-unavailable');
  if (raw.dropped) summary.observationReasons.push('browser-events-dropped');
  const markersAreComplete = actual.length === markerNames.length && markerNames.every((kind, index) => actual[index].kind === kind) &&
    actual.every((row, index) => index === 0 || row.epochMs >= actual[index - 1].epochMs);
  if (!markersAreComplete) summary.observationReasons.push('stock-action-markers-incomplete');
  const begin = actual.find(row => row.kind === 'workspace-start')?.epochMs;
  const end = actual.at(-1)?.epochMs;
  if (!begin || end < begin || end - begin > 180000) return summary;
  const since = when => when - begin;
  const inWindow = when => when >= begin - 750 && when <= end + 500;
  const timestamps = row => row.documentMs ?? row.epochMs;
  const events = recorded.filter(row => inWindow(timestamps(row)));
  summary.actions = actual.filter(row => inWindow(row.epochMs)).map(row => ({ marker: row.kind, ms: since(row.epochMs),
    route: row.route ?? 'other', document: row.document ?? null }));
  summary.browser = events.map(({ epochMs, documentMs, ...fields }) => ({ ...fields, ms: since(documentMs ?? epochMs),
    ...(documentMs !== undefined && { callbackDelayMs: epochMs - documentMs }) }));
  summary.status = summary.observationReasons.length ? 'incomplete' : 'observed';
  if (!server) {
    summary.serverAvailability = 'not-supplied';
    return summary;
  }
  const requests = server.requests.filter(row => inWindow(row.epochMs));
  summary.serverAvailability = !server.malformedClock && !server.unjoined &&
    requests.some(row => row.route === 'workspace-document' && row.status === 200) &&
    requests.some(row => row.route === 'notification-read' && row.status === 200) ? 'controls-observed' : 'incomplete';
  summary.server = requests.slice(0, maxRows).map(({ route, request, epochMs, completedMs, status }) =>
    ({ route, request, status, ms: since(epochMs), ...(completedMs !== undefined && { completedMs: since(completedMs) }) }));
  if (requests.length > maxRows) {
    summary.serverAvailability = 'incomplete';
    summary.observationReasons.push('server-window-truncated');
    summary.status = 'incomplete';
  }
  const sends = events.filter(row => row.kind === 'native-send');
  const pageErrors = events.filter(row => row.kind === 'notifications-pageerror');
  summary.connections = sends.map(send => {
    const terminal = events.find(row => row.kind === 'native-loadend' && row.document === send.document && row.xhr === send.xhr);
    const actionCandidates = [0, 2, 4, 6].filter(index => actual[index] && actual[index + 1] &&
      timestamps(send) >= actual[index].epochMs - clockAllowanceMs && timestamps(send) <= actual[index + 1].epochMs + clockAllowanceMs);
    const ingress = terminal ? requests.filter(row => row.route === 'notification-read' &&
      row.epochMs >= timestamps(send) - clockAllowanceMs && row.epochMs <= timestamps(terminal) + clockAllowanceMs) : [];
    const candidateErrors = terminal ? pageErrors.filter(row => row.epochMs >= timestamps(send) - clockAllowanceMs &&
      row.epochMs <= timestamps(terminal) + 100).length : 0;
    const safeConnection = raw.attached && summary.status === 'observed' && summary.serverAvailability === 'controls-observed' && terminal;
    return { document: send.document, xhr: send.xhr, ms: since(timestamps(send)),
      actionWindow: markersAreComplete && actionCandidates.length === 1 ? markerNames[actionCandidates[0]] : null,
      terminalStatus: terminal?.status ?? null, pageErrorCandidates: candidateErrors,
      ingress: !safeConnection ? 'unassigned' : ingress.length ? 'candidate-ingress-present' : 'no-candidate-ingress-observed',
      serverCandidateOrdinals: ingress.map(row => row.request) };
  });
  return summary;
}

async function readOwnedFile(path, maxBytes) {
  const file = await lstat(path);
  assert.ok(file.isFile() && file.size <= maxBytes);
}

export async function summarizeAttribution(browserPath, output, hostLog, pins, strictStatus) {
  assert.ok(['true', 'false'].includes(pins) && ['passed', 'failed'].includes(strictStatus));
  const identity = { productSource: exactSource, productTree: exactTree, verifiedArtifactIdentity: pins === 'true', strictStatus };
  let observation = { schemaVersion: 1, scope: 'Cocoa stock Task-history attribution', status: 'unqualified',
    observationReasons: ['artifact-identity-unverified'] };
  if (pins === 'true') {
    let browser;
    try {
      await readOwnedFile(browserPath, 256 * 1024);
      browser = JSON.parse(await readFile(browserPath, 'utf8'));
    } catch {
      observation.observationReasons = ['browser-observation-unavailable'];
    }
    if (browser) {
      let server;
      if (hostLog) {
        try {
          await readOwnedFile(hostLog, 16 * 1024 * 1024);
          const lines = createInterface({ input: createReadStream(hostLog), crlfDelay: Infinity });
          server = await readServerIngress(lines);
        } catch { /* Missing optional host timing leaves ingress unqualified. */ }
      }
      try { observation = normalizeHistory(browser, server); }
      catch { observation.observationReasons = ['browser-observation-schema-rejected']; }
    }
  }
  const ingressAttributionStatus = observation.status === 'observed' && observation.serverAvailability === 'controls-observed'
    ? 'candidate-correlation-available' : 'unqualified';
  await writeFile(output, JSON.stringify({ ...observation, ...identity, ingressAttributionStatus }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [browserPath, output, hostLog, pins, strictStatus, ...extra] = process.argv.slice(2);
    assert.ok(browserPath && output && !extra.length);
    await summarizeAttribution(browserPath, output, hostLog, pins, strictStatus);
  } catch {
    console.error('Cocoa stock history receipt rejected or unavailable.');
    process.exitCode = 1;
  }
}
