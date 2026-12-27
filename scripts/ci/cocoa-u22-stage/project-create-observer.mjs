import assert from 'node:assert/strict';

const limit = 8;
const markerNames = [
  'dialogConnected', 'readyForm', 'enabledConfirm', 'submitting', 'invalidControl', 'validationSummary',
  'optionsLoading', 'optionsDenied', 'optionsError', 'optionsRetry', 'stoppedBeforeDispatch', 'committedPendingNavigation',
];

export function instrumentProjectCreate(spec, observerUrl) {
  const replacements = [
    ['    let observedProjectCreatePosts = 0;', '    let observedProjectCreatePosts = 0; let projectObservation;'],
    ['      const projectCreateOutcome = waitForProjectCreateOutcome(', '      projectObservation = await observeProjectCreate(page, createdWorkspaceId).catch(() => undefined); const projectCreateOutcome = waitForProjectCreateOutcome('],
    ['      const resolvedProjectCreateOutcome = await projectCreateOutcome;', '      const resolvedProjectCreateOutcome = await projectCreateOutcome; projectObservation?.stop();'],
    ['body: JSON.stringify({ ...pilot, engine:', 'body: JSON.stringify({ ...pilot, projectCreateObservation: await projectObservation?.receipt(), engine:'],
  ];
  for (const [from, to] of replacements) {
    const first = spec.indexOf(from);
    assert.ok(first >= 0 && spec.indexOf(from, first + from.length) === -1, 'Exact diagnostic anchor changed.');
    spec = spec.slice(0, first) + to + spec.slice(first + from.length);
  }
  // Keep the original staged assertion line numbers for review and attribution.
  return 'import { observeProjectCreate } from ' + JSON.stringify(observerUrl) + '; ' + spec;
}

function installDomObserver(names) {
  const windowKey = '__coglatasProjectCreateObservation';
  if (Object.hasOwn(window, windowKey)) return false;
  const matched = id => document.querySelector('[data-testid="' + id + '"]');
  const firstForm = matched('project-create-form');
  const dialog = firstForm?.closest('[role="dialog"]');
  const initialButton = dialog?.querySelector('button[form="project-create-form"][type="submit"]');
  if (!dialog || !initialButton) return false;
  const controller = new AbortController();
  const signal = controller.signal;
  const ever = Object.fromEntries(names.map(name => [name, false]));
  let trustedButtonClick = false;
  let trustedFormSubmit = false;
  const snapshot = () => {
    const form = matched('project-create-form');
    const button = dialog.querySelector('button[form="project-create-form"][type="submit"]');
    return {
      dialogConnected: dialog.isConnected,
      readyForm: Boolean(form && !form.hidden),
      enabledConfirm: Boolean(button && !button.disabled),
      submitting: dialog.getAttribute('aria-busy') === 'true',
      invalidControl: Boolean(form?.querySelector('[aria-invalid="true"]')),
      validationSummary: Boolean(matched('project-create-error-summary')),
      optionsLoading: Boolean(matched('project-create-options-loading')),
      optionsDenied: Boolean(matched('project-create-options-denied')),
      optionsError: Boolean(matched('project-create-options-error')),
      optionsRetry: Boolean(matched('project-create-options-retry')),
      stoppedBeforeDispatch: matched('project-create-create-status')?.textContent.includes('stopped before it was sent') === true,
      committedPendingNavigation: Boolean(matched('project-create-pending')),
    };
  };
  const initial = snapshot();
  const sample = () => {
    const current = snapshot();
    for (const name of names) ever[name] ||= current[name];
    return current;
  };
  document.addEventListener('click', event => {
    const button = event.target instanceof Element ? event.target.closest('button[form="project-create-form"][type="submit"]') : null;
    if (event.isTrusted && button?.closest('[role="dialog"]') === dialog &&
      button.form === matched('project-create-form')) trustedButtonClick = true;
  }, { capture: true, signal });
  document.addEventListener('submit', event => {
    const form = matched('project-create-form');
    if (event.isTrusted && event.target === form && form?.closest('[role="dialog"]') === dialog) trustedFormSubmit = true;
  }, { capture: true, signal });
  const mutations = new MutationObserver(sample);
  mutations.observe(dialog, { subtree: true, childList: true, characterData: true, attributes: true,
    attributeFilter: ['disabled', 'hidden', 'aria-busy', 'aria-invalid'] });
  window[windowKey] = () => {
    const final = sample();
    mutations.disconnect();
    controller.abort();
    delete window[windowKey];
    return { trustedButtonClick, trustedFormSubmit, initial, ever, final };
  };
  return true;
}

async function observeDom(work, fallback) {
  let timer;
  try {
    return await Promise.race([work, new Promise(resolve => { timer = setTimeout(resolve, 800, fallback); })]);
  } catch {
    return fallback;
  } finally {
    clearTimeout(timer);
  }
}

export async function observeProjectCreate(page, workspaceId) {
  if (typeof workspaceId !== 'string' || !/^[a-f0-9-]{36}$/iu.test(workspaceId)) return;
  const origin = new URL(page.url()).origin;
  if (origin !== process.env.PLAYWRIGHT_BASE_URL || !/^http:\/\/127\.0\.0\.1:\d+$/u.test(origin)) return;
  const endpoint = origin + '/api/workspaces/' + workspaceId + '/projects';
  const requests = new Set();
  const transitions = [];
  let overflow = false;
  const record = (kind, request, status) => {
    if (transitions.length === limit) { overflow = true; return; }
    const ordinal = [...requests].indexOf(request) + 1;
    transitions.push(status === undefined ? { kind, ordinal } : { kind, ordinal, status });
  };
  const onRequest = request => {
    if (request.method() !== 'POST' || request.url() !== endpoint) return;
    if (requests.size === limit) { overflow = true; return; }
    requests.add(request);
    record('request', request);
  };
  const onResponse = response => {
    const request = response.request();
    if (requests.has(request)) record('response', request, response.status());
  };
  const onFailed = request => {
    if (requests.has(request)) record('failed', request);
  };
  page.on('request', onRequest);
  page.on('response', onResponse);
  page.on('requestfailed', onFailed);
  const domInstalled = await observeDom(page.evaluate(installDomObserver, markerNames), false);
  let snapshot;
  const stop = () => {
    if (snapshot) return snapshot;
    page.off('request', onRequest);
    page.off('response', onResponse);
    page.off('requestfailed', onFailed);
    snapshot = domInstalled
      ? observeDom(page.evaluate(() => window.__coglatasProjectCreateObservation?.() ?? null), null)
      : Promise.resolve(null);
    return snapshot;
  };
  return { stop, async receipt() { return { domInstalled, dom: await stop(), overflow, transitions }; } };
}

export function sanitizeProjectObservation(raw) {
  if (typeof raw?.domInstalled !== 'boolean' || typeof raw.overflow !== 'boolean' ||
      !Array.isArray(raw.transitions) || raw.transitions.length > limit) return null;
  const transitions = [];
  let started = 0;
  const responses = new Set();
  const failures = new Set();
  for (const item of raw.transitions) {
    if (!['request', 'response', 'failed'].includes(item?.kind) || !Number.isInteger(item.ordinal)) return null;
    if (item.kind === 'request') {
      if (item.ordinal !== ++started) return null;
    } else if (item.ordinal < 1 || item.ordinal > started) return null;
    if (item.kind === 'response') {
      if (responses.has(item.ordinal) || failures.has(item.ordinal) ||
          !Number.isInteger(item.status) || item.status < 100 || item.status > 599) return null;
      responses.add(item.ordinal);
      transitions.push({ kind: item.kind, ordinal: item.ordinal, status: item.status });
    } else {
      if (item.kind === 'failed') {
        if (failures.has(item.ordinal)) return null;
        failures.add(item.ordinal);
      }
      transitions.push({ kind: item.kind, ordinal: item.ordinal });
    }
  }
  const observation = raw.dom;
  let dom = null;
  if (observation !== null) {
    if (!raw.domInstalled || typeof observation?.trustedButtonClick !== 'boolean' ||
        typeof observation.trustedFormSubmit !== 'boolean') return null;
    dom = { trustedButtonClick: observation.trustedButtonClick, trustedFormSubmit: observation.trustedFormSubmit };
    for (const phase of ['initial', 'ever', 'final']) {
      if (!markerNames.every(name => typeof observation[phase]?.[name] === 'boolean')) return null;
      dom[phase] = Object.fromEntries(markerNames.map(name => [name, observation[phase][name]]));
    }
  }
  return { domInstalled: raw.domInstalled, dom, overflow: raw.overflow, transitions };
}
