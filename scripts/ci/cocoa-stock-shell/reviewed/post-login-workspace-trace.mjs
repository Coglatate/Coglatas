export async function tracePostLoginWorkspace(page, origin) {
  const events = [];
  const requestRecords = new WeakMap();
  const requestUrls = new Map();
  const eventUrls = new WeakMap();
  const documents = new Map();
  const started = performance.now();
  let currentDocument = null;
  let nextRequest = 0;
  let dropped = 0;

  function classify(value) {
    try {
      const url = new URL(value, origin);
      if (url.origin !== origin) return null;
      if (/^\/api\/notifications(?:\/|$)/u.test(url.pathname)) return { url: url.href, route: 'notifications' };
      if (/^\/api\/workspaces(?:\/|$)/u.test(url.pathname)) return { url: url.href, route: 'workspace-api' };
      const route = url.pathname === '/app/login' ? 'login-document'
        : url.pathname === '/app/workspaces' ? 'workspaces-document' : 'other-same-origin';
      return { url: url.href, route };
    } catch {
      return null;
    }
  }

  function record(event, details = {}, url = null) {
    if (events.length >= 200) { dropped++; return; }
    const entry = { event, ms: Math.round(performance.now() - started), currentDocument, ...details };
    events.push(entry);
    if (url) eventUrls.set(entry, url);
  }

  await page.exposeBinding('__postLoginWorkspaceTrace', ({ frame }, token, event, data) => {
    if (frame !== page.mainFrame() || typeof token !== 'string') return;
    if (!documents.has(token)) documents.set(token, documents.size + 1);
    const documentId = documents.get(token);
    if (event === 'document-start' || event === 'page-show') currentDocument = documentId;
    const target = data.url ? classify(data.url) : null;
    record(event, { documentId, route: target?.route ?? 'unassigned',
      ...(typeof data.status === 'number' ? { status: data.status } : {}),
      ...(typeof data.xhrId === 'number' ? { xhrId: data.xhrId } : {}),
      ...(typeof data.persisted === 'boolean' ? { persisted: data.persisted } : {}),
      ...(typeof data.accessControl === 'boolean' ? { accessControl: data.accessControl } : {}),
    }, target?.url);
  });
  await page.addInitScript(() => {
    if (self !== top) return;
    const token = crypto.randomUUID();
    const emit = (event, data) => void globalThis.__postLoginWorkspaceTrace(token, event, data).catch(() => {});
    emit('document-start', { url: location.href });
    addEventListener('pagehide', event => emit('page-hide', { url: location.href, persisted: event.persisted }));
    addEventListener('pageshow', event => emit('page-show', { url: location.href, persisted: event.persisted }));

    const apiPath = /^\/api\/(?:notifications|workspaces)(?:\/|$)/u;
    const targetFrom = value => /https?:\/\/[^\s"'<>]+|\/api\/(?:notifications|workspaces)[^\s"'<>]*/u.exec(value)?.[0]?.replace(/\.$/u, '');
    const reportError = (event, value) => {
      const details = typeof value === 'string' ? value : String(value?.message ?? '');
      const target = targetFrom(details);
      if (!target || !URL.canParse(target, location.origin) || !/XMLHttpRequest|access control/iu.test(details)) return;
      const url = new URL(target, location.origin);
      if (url.origin === location.origin && apiPath.test(url.pathname)) {
        emit(event, { url: url.href, accessControl: /access control/iu.test(details) });
      }
    };
    addEventListener('error', event => reportError('document-error', event.message));
    addEventListener('unhandledrejection', event => reportError('document-rejection', event.reason));

    let nextXhr = 0;
    const monitored = new WeakMap();
    const open = XMLHttpRequest.prototype.open;
    const send = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url, ...args) {
      const result = open.call(this, method, url, ...args);
      monitored.delete(this);
      if (typeof method === 'string' && method.toUpperCase() === 'GET' && (typeof url === 'string' || url instanceof URL)) {
        const parsed = new URL(url, location.origin);
        if (parsed.origin === location.origin && apiPath.test(parsed.pathname)) monitored.set(this, parsed.href);
      }
      return result;
    };
    XMLHttpRequest.prototype.send = function (...args) {
      const url = monitored.get(this);
      if (url) {
        const xhrId = ++nextXhr;
        const handlers = new Map();
        for (const event of ['error', 'abort', 'load', 'loadend']) {
          const handler = () => {
            emit(`native-${event}`, { url, xhrId, status: this.status });
            if (event === 'loadend') for (const [name, callback] of handlers) this.removeEventListener(name, callback);
          };
          this.addEventListener(event, handler, { once: true });
          handlers.set(event, handler);
        }
        emit('native-send', { url, xhrId });
      }
      return send.apply(this, args);
    };
  });

  page.on('request', request => {
    const target = classify(request.url());
    const navigation = request.isNavigationRequest() && request.resourceType() === 'document';
    if (!target || (!navigation && (request.method() !== 'GET' ||
      !['workspace-api', 'notifications'].includes(target.route)))) return;
    const requestId = ++nextRequest;
    const entry = { requestId, route: target.route, navigation, documentAtStart: currentDocument };
    requestRecords.set(request, entry);
    requestUrls.set(requestId, target.url);
    record('browser-request', entry);
  });
  page.on('response', response => {
    const entry = requestRecords.get(response.request());
    if (entry) record('browser-response', { ...entry, status: response.status() });
  });
  page.on('requestfinished', request => {
    const entry = requestRecords.get(request);
    if (entry) record('browser-finished', entry);
  });
  page.on('requestfailed', request => {
    const entry = requestRecords.get(request);
    if (entry) record('browser-failed', { ...entry, canceled: /abort|cancel/iu.test(request.failure()?.errorText ?? '') });
  });
  page.on('framenavigated', frame => {
    if (frame === page.mainFrame()) record('main-frame-navigation', { route: classify(frame.url())?.route ?? 'unassigned' });
  });
  page.on('pageerror', ({ message }) => {
    const rawTarget = /https?:\/\/[^\s"'<>]+|\/api\/(?:notifications|workspaces)[^\s"'<>]*/u.exec(message)?.[0]?.replace(/\.$/u, '');
    const target = rawTarget ? classify(rawTarget) : null;
    record('uncaught-page-error', { route: target?.route ?? 'unassigned', accessControl: /access control/iu.test(message) }, target?.url);
  });
  page.on('console', message => {
    if (message.type() !== 'error') return;
    const viewportParser = message.text() === 'Viewport argument key "interactive-widget" not recognized and ignored.';
    record('console-error', { viewportParser });
  });

  return {
    mark: record,
    receipt() {
      const requests = events.filter(entry => entry.event === 'browser-request');
      for (const entry of events) {
        if (!/^(?:native-|document-error|document-rejection|uncaught-page-error)/u.test(entry.event)) continue;
        const url = eventUrls.get(entry);
        if (!url) continue;
        entry.sameUrlRequestIds = requests.filter(request => requestUrls.get(request.requestId) === url).map(request => request.requestId);
        if (entry.documentId) entry.sameUrlSameDocumentRequestIds = requests.filter(request =>
          request.documentAtStart === entry.documentId && requestUrls.get(request.requestId) === url).map(request => request.requestId);
      }
      return { events, dropped };
    },
  };
}
