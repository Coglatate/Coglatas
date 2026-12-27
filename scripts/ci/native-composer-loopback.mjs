import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const entry = '/app/dm/mobile-dm-1';
const detail = '/api/conversations/mobile-dm-1';
const messages = `${detail}/messages`;
const read = `${detail}/read`;
const csrfPath = '/api/security/csrf-token';
const runtimeConfigPath = '/api/ui/runtime-config.js';
const indexRoutes = new Set([entry, '/app', '/app/', '/app/index.html']);
const baseReads = new Set(['/api/auth/me', '/api/auth/status', '/api/tenants/current', '/api/workspaces',
  '/api/workspaces/capabilities']);
const fixtureReads = new Set(['/api/conversations', detail, messages, csrfPath]);

function loopbackOrigin(value) {
  const url = new URL(value);
  assert.equal(url.origin, value);
  assert.equal(url.protocol, 'http:');
  assert.equal(url.hostname, '127.0.0.1');
  assert(url.port);
  return url;
}

const hash = data => createHash('sha256').update(data).digest('hex');
const boundedCounts = values => Object.fromEntries(Object.entries(values)
  .map(([key, count]) => [key, Math.min(count, 999)]));

export async function parseNativeComposerBody(chunks, requestHeaders) {
  const limit = 2048;
  assert.match(requestHeaders['content-type'] ?? '', /^application\/json(?:\s*;|$)/iu);
  const declaredSize = requestHeaders['content-length'];
  if (declaredSize !== undefined) {
    assert.match(declaredSize, /^\d+$/u);
    assert(Number(declaredSize) <= limit);
  }
  const accepted = [];
  let size = 0;
  for await (const chunk of chunks) {
    assert(Buffer.isBuffer(chunk));
    size += chunk.length;
    assert(size <= limit);
    accepted.push(chunk);
  }
  if (declaredSize !== undefined) assert.equal(size, Number(declaredSize));
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(accepted)));
}

export function authenticateNativeComposerArtifact(manifestPath, inventoryPath) {
  const product = JSON.parse(readFileSync(manifestPath, 'utf8'));
  for (const key of ['headSha', 'tree']) assert.match(product[key], /^[a-f0-9]{40}$/u);
  for (const key of ['indexHash', 'inventoryHash']) assert.match(product[key], /^[a-f0-9]{64}$/u);
  const expectedInventory = readFileSync(inventoryPath);
  assert.equal(hash(expectedInventory), product.inventoryHash);
  const hashes = new Map();
  for (const line of expectedInventory.toString('utf8').trimEnd().split(/\r?\n/u)) {
    const fields = /^([a-f0-9]{64}) {2}([\w.\/-]+)$/u.exec(line);
    assert(fields);
    assert(!hashes.has(fields[2]) && !fields[2].split('/').some(part => ['', '.', '..'].includes(part)));
    hashes.set(fields[2], fields[1]);
  }
  const files = readdirSync(product.artifact, { recursive: true, withFileTypes: true }).filter(item => !item.isDirectory());
  assert.equal(files.length, hashes.size);
  assert.equal(hashes.get('index.html'), product.indexHash);
  for (const file of files) {
    assert(file.isFile());
    const path = join(file.parentPath, file.name);
    assert.equal(hash(readFileSync(path)), hashes.get(relative(product.artifact, path).split(sep).join('/')));
  }
  return { product, hashes };
}

export async function createNativeComposerFixture({ origin, assetHashes, fetchMaintained, installMobileMessagingFixture }) {
  const expectedOrigin = loopbackOrigin(origin);
  assert.equal(typeof installMobileMessagingFixture, 'function');
  const sent = [];
  const stock = { fixtureReadMarkers: 0 };
  const counts = { sendAttempts: 0, acceptedSends: 0, csrfConfirmed: false, expectedCharacter: false,
    readMarkers: 0, forbiddenWrites: 0, wrongOrigin: 0, deniedRequests: 0, realtimeUnavailable: 0, runtimeConfigFallbacks: 0 };
  const reads = { entryDocuments: 0, documentNavigations: 0, otherDocuments: 0, scripts: 0, styles: 0,
    otherAssets: 0, conversationLists: 0, dmDetails: 0, dmMessages: 0, csrf: 0, shell: 0 };
  const deniedReadTypes = { icon: 0, api: 0, appAsset: 0, other: 0 };
  const registered = new Map();
  await installMobileMessagingFixture({
    // Reuse maintained HTTP fixture handlers. Locale is established by the real browser profile.
    addInitScript: async () => {},
    route: async (pattern, handler) => registered.set(pattern, handler),
  }, origin, sent, stock);
  const csrfHandler = registered.get(`${origin}${csrfPath}`);
  const conversationHandler = registered.get(`${origin}/api/conversations**`);
  assert.equal(typeof csrfHandler, 'function');
  assert.equal(typeof conversationHandler, 'function');
  const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
  const status = code => new Response(null, { status: code, headers });
  async function respondToFixture(handler, method, url, requestHeaders, body) {
    let result;
    await handler({
      request: () => ({ url: () => url.href, method: () => method, headers: () => requestHeaders, postDataJSON: () => body }),
      fulfill: ({ json }) => { result = Response.json(json, { headers }); },
      fallback: () => { result = status(404); },
    });
    assert(result);
    return result;
  }
  async function handle({ method, target, requestHeaders, requestBody = async () => null }) {
    if (!target.startsWith('/') || target.startsWith('//') || /[\\\x00-\x20]/u.test(target) ||
        requestHeaders.host !== expectedOrigin.host ||
        (requestHeaders.origin && requestHeaders.origin !== origin) ||
        (requestHeaders.referer && !requestHeaders.referer.startsWith(`${origin}/`)) ||
        requestHeaders['sec-fetch-site'] === 'cross-site') {
      counts.wrongOrigin++;
      return status(403);
    }
    const url = new URL(target, origin);
    const path = url.pathname;
    if (method === 'POST' && path === '/hubs/app/negotiate') {
      counts.realtimeUnavailable++;
      return status(404);
    }
    if (method === 'POST' && !url.search && (path === messages || path === read)) {
      const tokenReply = await respondToFixture(csrfHandler, 'GET', new URL(csrfPath, origin), {}, null);
      const { token, headerName } = await tokenReply.json();
      if (path === messages) counts.sendAttempts++;
      if (requestHeaders[headerName.toLowerCase()] !== token) {
        counts.forbiddenWrites++;
        return status(403);
      }
      const body = await requestBody().catch(() => null);
      if (path === read) {
        if (!body || typeof body !== 'object' || Object.keys(body).length !== 1 ||
            ![null, 'existing-dm-1', 'sent-dm-1'].includes(body.lastReadMessageId)) {
          counts.forbiddenWrites++;
          return status(400);
        }
        const result = await respondToFixture(conversationHandler, method, url, requestHeaders, body);
        counts.readMarkers = stock.fixtureReadMarkers;
        return result;
      }
      if (counts.acceptedSends) return status(409);
      if (!body || typeof body.body !== 'string' || !/^[Aa]$/u.test(body.body) || typeof body.clientRequestId !== 'string' ||
          !/^[\w-]{1,128}$/u.test(body.clientRequestId) ||
          !Array.isArray(body.mentionedUserIds) || body.mentionedUserIds.length !== 0 ||
          Object.keys(body).some(key => !['body', 'clientRequestId', 'mentionedUserIds'].includes(key))) {
        counts.forbiddenWrites++;
        return status(400);
      }
      // Reserve synchronously after parsing to prevent duplicated accepted sends.
      if (counts.acceptedSends) return status(409);
      counts.acceptedSends++;
      const result = await respondToFixture(conversationHandler, method, url, requestHeaders, body);
      assert.equal(sent.length, 1);
      counts.csrfConfirmed = sent[0].csrfPresent;
      counts.expectedCharacter = /^[Aa]$/u.test(sent[0].body);
      return result;
    }
    if (!['GET', 'HEAD'].includes(method)) {
      counts.forbiddenWrites++;
      return status(405);
    }
    if (path === '/' && !url.search) {
      return new Response(null, { status: 302, headers: { ...headers, location: '/app/' } });
    }
    if (path === runtimeConfigPath) {
      // The maintained static host returns 404 for this optional deployed-host script.
      counts.runtimeConfigFallbacks++;
      return method === 'HEAD' ? status(404) : Response.json({ error: 'Endpoint not found.' }, { status: 404, headers });
    }
    if (method === 'GET' && fixtureReads.has(path)) {
      const result = await respondToFixture(path === csrfPath ? csrfHandler : conversationHandler, method, url, requestHeaders, null);
      if (result.ok) {
        if (path === detail) reads.dmDetails++;
        else if (path === messages) reads.dmMessages++;
        else if (path === csrfPath) reads.csrf++;
        else reads.conversationLists++;
      }
      return result;
    }
    const asset = path.startsWith('/app/') ? path.slice(5) : '';
    const sha = indexRoutes.has(path) ? assetHashes.get('index.html') : assetHashes.get(asset);
    if (sha || path === '/health' || (method === 'GET' && baseReads.has(path))) {
      const upstream = await fetchMaintained({ path: url.pathname + url.search, method });
      if (upstream.status !== 200) return status(502);
      const body = method === 'HEAD' ? null : Buffer.from(await upstream.arrayBuffer());
      if (sha && body && hash(body) !== sha) return status(502);
      if (method === 'GET') {
        if (path === entry) {
          reads.entryDocuments++;
          if (requestHeaders['sec-fetch-mode'] === 'navigate' && requestHeaders['sec-fetch-dest'] === 'document') {
            reads.documentNavigations++;
          }
        } else if (indexRoutes.has(path)) reads.otherDocuments++;
        else if (asset.endsWith('.js')) reads.scripts++;
        else if (asset.endsWith('.css')) reads.styles++;
        else if (sha) reads.otherAssets++;
        else if (baseReads.has(path)) reads.shell++;
      }
      const contentType = upstream.headers.get('content-type') ?? 'application/octet-stream';
      return new Response(body, { headers: { ...headers, 'content-type': contentType } });
    }
    counts.deniedRequests++;
    if (path === '/favicon.ico' || path === '/app/favicon.ico') deniedReadTypes.icon++;
    else if (path.startsWith('/api/')) deniedReadTypes.api++;
    else if (path.startsWith('/app/')) deniedReadTypes.appAsset++;
    else deniedReadTypes.other++;
    return status(404);
  }
  return { handle, receipt: () => ({ ...counts, reads: boundedCounts(reads), deniedReadTypes: boundedCounts(deniedReadTypes) }) };
}

async function run([port, upstreamOrigin, manifestPath, inventoryPath, fixtureOption, fixtureModulePath]) {
  assert.match(port, /^[1-9]\d{3,4}$/u);
  assert(Number(port) <= 65535);
  const upstream = loopbackOrigin(upstreamOrigin);
  const origin = `http://127.0.0.1:${port}`;
  assert.notEqual(upstream.origin, origin);
  assert.equal(fixtureOption, '--fixture-module');
  assert(fixtureModulePath);
  const { installMobileMessagingFixture } = await import(pathToFileURL(resolve(fixtureModulePath)).href);
  const { product, hashes } = authenticateNativeComposerArtifact(manifestPath, inventoryPath);
  const fixture = await createNativeComposerFixture({
    origin, assetHashes: hashes, installMobileMessagingFixture,
    fetchMaintained: ({ path, method }) => fetch(new URL(path, upstream), { method, redirect: 'error' }),
  });
  const server = createServer(async (request, response) => {
    try {
      const result = await fixture.handle({
        target: request.url ?? '', method: request.method, requestHeaders: request.headers,
        requestBody: () => parseNativeComposerBody(request, request.headers),
      });
      response.writeHead(result.status, Object.fromEntries(result.headers));
      response.end(result.body ? Buffer.from(await result.arrayBuffer()) : undefined);
    } catch {
      response.writeHead(502).end();
    }
  });
  server.on('upgrade', (_request, socket) => {
    socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
  });
  server.listen(Number(port), '127.0.0.1', () => {
    console.log(JSON.stringify({ stage: 'loopback-ready', origin, entry, source: product.headSha, tree: product.tree, files: hashes.size }));
  });
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => server.close(() => console.log(JSON.stringify({ stage: 'loopback-closed', ...fixture.receipt() }))));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === '--verify-artifact') {
    const { product, hashes } = authenticateNativeComposerArtifact(process.argv[3], process.argv[4]);
    console.log(JSON.stringify({ stage: 'artifact-verified', source: product.headSha, tree: product.tree,
      indexSha256: product.indexHash, inventorySha256: product.inventoryHash, files: hashes.size }));
  } else {
    await run(process.argv.slice(2));
  }
}
