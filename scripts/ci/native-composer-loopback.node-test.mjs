import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { installMobileMessagingFixture } from './android-composer-keyboard-trial.mjs';
import { createNativeComposerFixture, parseNativeComposerBody } from './native-composer-loopback.mjs';
import { summarizeInitialDraftHierarchy, webViewDraftPoint } from './native-webview-driver.mjs';

const origin = 'http://127.0.0.1:54190';
const host = '127.0.0.1:54190';
const route = '/app/dm/mobile-dm-1';
const messages = '/api/conversations/mobile-dm-1/messages';
const body = { body: 'A', clientRequestId: 'native-fixture-1', mentionedUserIds: [] };

async function isolated() {
  const indexBytes = Buffer.from('<!doctype html><title>offline control bytes</title>');
  const scriptBytes = Buffer.from('void 0;');
  const assetHashes = new Map([['index.html', createHash('sha256').update(indexBytes).digest('hex')],
    ['changed.js', 'a'.repeat(64)], ['verified.js', createHash('sha256').update(scriptBytes).digest('hex')]]);
  const forwarded = [];
  const adapter = await createNativeComposerFixture({ origin, assetHashes, installMobileMessagingFixture, async fetchMaintained(request) {
    forwarded.push(request);
    if (request.path === route) return new Response(indexBytes, { headers: { 'content-type': 'text/html' } });
    if (request.path === '/app/verified.js') return new Response(scriptBytes);
    if (request.path === '/api/auth/me') return Response.json({ userId: 'mock-user-a' });
    return new Response('unexpected bytes');
  } });
  const call = (method, target, headers = {}, json = body) => adapter.handle({
    method, target, requestHeaders: { host, ...headers }, requestBody: async () => json,
  });
  return { call, receipt: adapter.receipt, indexBytes, forwarded };
}

test('passes only the original index bytes and stock shell reads', async () => {
  const { call, receipt, indexBytes, forwarded } = await isolated();
  assert.deepEqual(Buffer.from(await (await call('GET', route)).arrayBuffer()), indexBytes);
  assert.equal((await call('GET', route, { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' })).status, 200);
  assert.equal((await (await call('GET', '/api/auth/me')).json()).userId, 'mock-user-a');
  assert.equal((await call('GET', '/app/verified.js')).status, 200);
  assert.equal((await call('GET', '/app/changed.js')).status, 502);
  for (const denied of ['/favicon.ico', '/api/unapproved', '/app/unapproved', '/other']) {
    assert.equal((await call('GET', denied)).status, 404);
  }
  assert.deepEqual(forwarded.map(item => item.path), [route, route, '/api/auth/me', '/app/verified.js', '/app/changed.js']);
  assert.deepEqual(receipt().reads, { entryDocuments: 2, documentNavigations: 1, otherDocuments: 0,
    scripts: 1, styles: 0, otherAssets: 0, conversationLists: 0, dmDetails: 0, dmMessages: 0, csrf: 0, shell: 1 });
  assert.deepEqual(receipt().deniedReadTypes, { icon: 1, api: 1, appAsset: 1, other: 1 });
});

test('rejects foreign requests, out-of-scope writes and unsupported realtime without forwarding', async () => {
  const { call, receipt, forwarded } = await isolated();
  assert.equal((await call('GET', route, { host: 'external.invalid:54190' })).status, 403);
  assert.equal((await call('GET', route, { origin: 'https://external.invalid' })).status, 403);
  assert.equal((await call('GET', '//external.invalid/app')).status, 403);
  assert.equal((await call('GET', route, { referer: 'http://127.0.0.1:54190.external.invalid/' })).status, 403);
  assert.equal((await call('POST', '/api/workspaces')).status, 405);
  assert.equal((await call('DELETE', messages)).status, 405);
  assert.equal((await call('POST', '/hubs/app/negotiate?negotiateVersion=1')).status, 404);
  assert.deepEqual(forwarded, []);
  assert.equal(receipt().wrongOrigin, 4);
  assert.equal(receipt().forbiddenWrites, 2);
  assert.equal(receipt().realtimeUnavailable, 1);
});

test('reuses the maintained DM and CSRF fixtures and accepts one bounded Send only', async () => {
  const { call, receipt, forwarded } = await isolated();
  const conversation = await (await call('GET', '/api/conversations/mobile-dm-1')).json();
  assert.equal(conversation.workspaceId, 'static-workspace-1');
  assert.equal(conversation.members.length, 2);
  assert.equal((await (await call('GET', messages)).json()).items.length, 1);
  const challenge = await (await call('GET', '/api/security/csrf-token')).json();
  const auth = { [challenge.headerName.toLowerCase()]: challenge.token };
  assert.equal((await call('POST', messages)).status, 403);
  assert.equal((await call('POST', messages, auth, { ...body, body: ['A'] })).status, 400);
  assert.equal((await call('POST', '/api/conversations/mobile-dm-1/read', auth, { lastReadMessageId: 'other-id' })).status, 400);
  assert.equal((await call('POST', '/api/conversations/mobile-dm-1/read', auth, { lastReadMessageId: 'existing-dm-1' })).status, 200);
  const outcomes = await Promise.all([call('POST', messages, auth), call('POST', messages, auth)]);
  assert.deepEqual(outcomes.map(item => item.status).sort(), [200, 409]);
  const sent = await outcomes.find(item => item.ok).json();
  assert.equal(sent.body, body.body);
  assert.equal(sent.clientRequestId, body.clientRequestId);
  assert.deepEqual(receipt(), {
    sendAttempts: 4, acceptedSends: 1, csrfConfirmed: true, expectedCharacter: true, readMarkers: 1,
    forbiddenWrites: 3, wrongOrigin: 0, deniedRequests: 0, realtimeUnavailable: 0, runtimeConfigFallbacks: 0,
    reads: { entryDocuments: 0, documentNavigations: 0, otherDocuments: 0, scripts: 0, styles: 0,
      otherAssets: 0, conversationLists: 0, dmDetails: 1, dmMessages: 1, csrf: 1, shell: 0 },
    deniedReadTypes: { icon: 0, api: 0, appAsset: 0, other: 0 },
  });
  assert.deepEqual(forwarded, []);
});

test('summarizes draft hierarchy without returning node data', () => {
  const provider = 'org.coglatas.trial.webview';
  const node = (pkg, label) => `<node package="${pkg}" class="android.widget.EditText" text="${label}"/>`;
  const tree = (...nodes) => `<hierarchy rotation="0">${nodes.join('')}</hierarchy>`;
  assert.deepEqual(summarizeInitialDraftHierarchy('unavailable', provider),
    { hierarchyAvailable: false, editableCount: null, uniqueKnownLabel: null, uniqueResourceId: null });
  assert.deepEqual(summarizeInitialDraftHierarchy(tree(node('another.app', 'Message'), node(provider, 'synthetic private value')), provider),
    { hierarchyAvailable: true, editableCount: 1, uniqueKnownLabel: false, uniqueResourceId: false });
  assert.deepEqual(summarizeInitialDraftHierarchy(tree(node(provider, '本文を入力')), provider),
    { hierarchyAvailable: true, editableCount: 1, uniqueKnownLabel: true, uniqueResourceId: false });
  assert.deepEqual(summarizeInitialDraftHierarchy(tree(node(provider, 'Message'), node(provider, 'メッセージ')), provider),
    { hierarchyAvailable: true, editableCount: 2, uniqueKnownLabel: false, uniqueResourceId: false });
});

test('proves WebView draft identity and exact phase values through its resource ID', () => {
  const provider = 'org.coglatas.trial.webview';
  const node = ({ pkg = provider, id = 'message-draft', className = 'android.widget.EditText',
    enabled = 'true', bounds = '[4,12][44,32]', text = '' } = {}) =>
    `<node package="${pkg}" class="${className}" resource-id="${id}" enabled="${enabled}" bounds="${bounds}" text="${text}"/>`;
  const tree = (...nodes) => `<hierarchy rotation="0">${nodes.join('')}</hierarchy>`;
  assert.deepEqual(webViewDraftPoint(tree(node()), provider, ['']), [24, 22]);
  assert.equal(summarizeInitialDraftHierarchy(tree(node()), provider).uniqueResourceId, true);
  assert.deepEqual(webViewDraftPoint(tree(node({ text: 'a' })), provider, ['A', 'a']), [24, 22]);
  assert.equal(webViewDraftPoint(tree(node({ text: 'a' })), provider, ['']), null);
  assert.equal(webViewDraftPoint(tree(node()), provider, ['A', 'a']), null);
  for (const invalid of [node({ id: 'other-draft' }), node({ id: '' }), node({ pkg: 'another.app' }),
    node({ className: 'android.widget.TextView' }), node({ enabled: 'false' }), node({ bounds: '[4,12][4,12]' })]) {
    assert.equal(webViewDraftPoint(tree(invalid), provider, ['']), null);
  }
  assert.equal(webViewDraftPoint(tree(node(), node()), provider, ['']), null);
  assert.equal(webViewDraftPoint(tree(node(), node({ enabled: 'false' })), provider, ['']), null);
  assert.equal(webViewDraftPoint(node(), provider, ['']), null);
});

test('bounds chunked and declared JSON bodies, validating media type and UTF-8', async () => {
  const json = Buffer.from(JSON.stringify(body));
  const jsonType = { 'content-type': 'application/json; charset=utf-8' };
  assert.deepEqual(await parseNativeComposerBody([json.subarray(0, 9), json.subarray(9)], jsonType), body);
  assert.deepEqual(await parseNativeComposerBody([json], { ...jsonType, 'content-length': `${json.length}` }), body);
  await assert.rejects(parseNativeComposerBody([json], { ...jsonType, 'content-length': '4096' }));
  await assert.rejects(parseNativeComposerBody([json], { ...jsonType, 'content-length': '9' }));
  await assert.rejects(parseNativeComposerBody([Buffer.alloc(1024), Buffer.alloc(1025)], jsonType));
  await assert.rejects(parseNativeComposerBody([Buffer.from([0xc1, 0x88])], jsonType));
  await assert.rejects(parseNativeComposerBody([json], { 'content-type': 'text/plain' }));
});
