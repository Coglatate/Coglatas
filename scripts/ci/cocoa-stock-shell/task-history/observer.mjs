import { writeFileSync } from 'node:fs';

export const markerNames = ['workspace-start', 'workspace-return', 'task-start', 'task-return',
  'back-start', 'back-return', 'forward-start', 'forward-return'];
const cap = 360;
const nativeKinds = new Set(['document-start', 'page-hide', 'page-show', 'native-send', 'native-error',
  'native-abort', 'native-load', 'native-loadend', 'window-error', 'window-rejection']);
const routeNames = new Set(['workspaces', 'task', 'conversation', 'other']);
const notificationError = /access control/iu;
const notificationPath = /\/api\/notifications(?:[?\s"']|$)/iu;

export async function snapshotLegacyConversation(page, origin, legacyPath, alphaMain, target, workspaceId) {
  let timeout;
  try {
    const snapshot = page.evaluate(({ origin, legacyPath, canonicalPath, title, workspaceId }) => {
      const byTestId = id => document.querySelector(`[data-testid="${id}"]`);
      const channel = byTestId('channel-messaging-page');
      const picker = byTestId('workspace-switcher');
      const heading = Array.from(channel?.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"]') ?? [])
        .find(node => node.textContent?.trim() === title);
      const path = location.origin === origin ? location.pathname : '';
      return {
        route: path === legacyPath ? 'legacy' : path === canonicalPath ? 'canonical' :
          path === '/app/workspaces' ? 'workspaces' : path === '/app/login' ? 'sign-in' : 'other',
        picker: !picker ? 'absent' : !picker.value ? 'unselected' : picker.value === workspaceId ? 'expected' : 'other',
        shell: !!byTestId('app-shell'), channel: !!channel, heading: !!heading,
        headingVisible: !!heading && heading.getClientRects().length > 0 && getComputedStyle(heading).visibility === 'visible',
        loading: !!byTestId('messages-loading-state'), sessionExpired: !!byTestId('messages-session-expired'),
        bodyHidden: !!byTestId('body-hidden-state'), empty: !!byTestId('no-messages-state'),
      };
    }, { origin, legacyPath, canonicalPath: `${alphaMain}/channels/${target.id}`, title: target.title, workspaceId });
    return await Promise.race([snapshot, new Promise(resolve => { timeout = setTimeout(resolve, 750, null); })]);
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

export async function observeTaskHistory(page, origin, exactTaskPath) {
  const rows = [];
  const documentOrdinals = new Map();
  const requests = new WeakMap();
  let liveDocument = null;
  let requestNumber = 0;
  let dropped = 0;
  let armed = false;
  let attached = false;
  const epoch = () => Math.round(performance.timeOrigin + performance.now());
  function classify(value) {
    try {
      const url = new URL(value, origin);
      if (url.origin !== origin) return 'other';
      if (url.pathname === '/app/workspaces') return 'workspaces';
      if (url.pathname === exactTaskPath) return 'task';
      if (/^\/app\/(?:conversations\/[^/]+|workspaces\/[^/]+\/channels\/[^/]+)$/u.test(url.pathname)) return 'conversation';
    } catch { /* Route remains unassigned. */ }
    return 'other';
  }
  function record(kind, fields = {}) {
    if (rows.length === cap) { rows.shift(); dropped++; }
    rows.push({ kind, epochMs: epoch(), ...fields });
  }
  try {
    await page.exposeBinding('__cocoaStockHistoryObserve', ({ frame }, token, kind, route, clock, xhr, value) => {
      if (frame !== page.mainFrame() || !nativeKinds.has(kind) || !routeNames.has(route) ||
          typeof token !== 'string' || !/^[a-f\d-]{36}$/u.test(token) || !Number.isFinite(clock)) return;
      if (!documentOrdinals.has(token)) documentOrdinals.set(token, documentOrdinals.size + 1);
      const document = documentOrdinals.get(token);
      if (kind === 'document-start' || kind === 'page-show') liveDocument = document;
      record(kind, { document, route, documentMs: Math.round(clock),
        ...(Number.isInteger(xhr) && xhr > 0 && { xhr }),
        ...(typeof value === 'boolean' && { persisted: value }),
        ...(Number.isInteger(value) && value >= 0 && value <= 599 && { status: value }),
      });
    });
    await page.addInitScript(({ taskPath }) => {
      if (self !== top) return;
      const token = crypto.randomUUID();
      const route = () => {
        if (location.pathname === '/app/workspaces') return 'workspaces';
        if (location.pathname === taskPath) return 'task';
        if (/^\/app\/(?:conversations\/[^/]+|workspaces\/[^/]+\/channels\/[^/]+)$/u.test(location.pathname)) return 'conversation';
        return 'other';
      };
      const sendEvent = (kind, xhr, value) => {
        try {
          void globalThis.__cocoaStockHistoryObserve(token, kind, route(), performance.timeOrigin + performance.now(), xhr, value).catch(() => {});
        } catch { /* Observation never changes browser behavior. */ }
      };
      function matches(error) {
        const text = typeof error === 'string' ? error : String(error?.message ?? '');
        return /access control/iu.test(text) && /\/api\/notifications(?:[?\s"']|$)/iu.test(text);
      }
      sendEvent('document-start');
      addEventListener('pagehide', event => sendEvent('page-hide', undefined, event.persisted));
      addEventListener('pageshow', event => sendEvent('page-show', undefined, event.persisted));
      addEventListener('error', event => { if (matches(event.message)) sendEvent('window-error'); });
      addEventListener('unhandledrejection', event => { if (matches(event.reason)) sendEvent('window-rejection'); });
      const watched = new WeakSet();
      let count = 0;
      const { open, send } = XMLHttpRequest.prototype;
      XMLHttpRequest.prototype.open = function (method, target, ...args) {
        const result = open.call(this, method, target, ...args);
        try {
          watched.delete(this);
          if (typeof method === 'string' && method.toUpperCase() === 'GET' &&
              (typeof target === 'string' || target instanceof URL)) {
            const parsed = new URL(target, location.href);
            if (parsed.origin === location.origin && parsed.pathname === '/api/notifications') watched.add(this);
          }
        } catch { /* Native open result is unchanged. */ }
        return result;
      };
      XMLHttpRequest.prototype.send = function (...args) {
        if (watched.has(this)) {
          const xhr = ++count;
          const callbacks = new Map();
          try {
            for (const event of ['error', 'abort', 'load', 'loadend']) {
              const listener = () => {
                sendEvent(`native-${event}`, xhr, this.status);
                if (event === 'loadend') for (const [type, handler] of callbacks) this.removeEventListener(type, handler);
              };
              this.addEventListener(event, listener, { once: true });
              callbacks.set(event, listener);
            }
            sendEvent('native-send', xhr);
          } catch { /* Native send result is unchanged. */ }
        }
        return send.apply(this, args);
      };
    }, { taskPath: exactTaskPath });
    page.on('framenavigated', frame => {
      if (frame === page.mainFrame()) record('frame-navigation', { route: classify(frame.url()) });
    });
    page.on('request', request => {
      const url = new URL(request.url());
      if (url.origin !== origin || request.method() !== 'GET') return;
      const kind = url.pathname === '/api/notifications' ? 'notification' :
        request.isNavigationRequest() && request.resourceType() === 'document' ? classify(url.href) : null;
      if (!kind || kind === 'other') return;
      if (kind !== 'notification') {
        try { if (request.frame() !== page.mainFrame()) return; }
        catch { return; }
      }
      const fields = { route: kind, request: ++requestNumber, document: liveDocument };
      requests.set(request, fields);
      record('browser-request', fields);
    });
    page.on('response', response => {
      const fields = requests.get(response.request());
      if (fields) record('browser-response', { ...fields, status: response.status() });
    });
    page.on('requestfailed', request => {
      const fields = requests.get(request);
      if (fields) record('browser-failed', { ...fields, canceled: /abort|cancel/iu.test(request.failure()?.errorText ?? '') });
    });
    page.on('pageerror', ({ message }) => {
      if (notificationError.test(message) && notificationPath.test(message)) record('notifications-pageerror');
    });
    attached = true;
  } catch { /* Unavailable observation leaves the stock result authoritative. */ }

  return {
    mark(kind) {
      if (!markerNames.includes(kind)) return;
      if (kind === 'workspace-start' && !armed) {
        armed = true;
        const cutoff = epoch() - 750;
        const first = rows.findIndex(row => (row.documentMs ?? row.epochMs) >= cutoff);
        rows.splice(0, first < 0 ? rows.length : first);
        dropped = 0;
      }
      record(kind, { document: liveDocument, route: classify(page.url()) });
    },
    finish(path) {
      try {
        if (path) writeFileSync(path, JSON.stringify({ attached, dropped, rows }) + '\n', { flag: 'wx', mode: 0o600 });
      } catch { /* Restricted output failure is not a stock acceptance result. */ }
    },
  };
}
