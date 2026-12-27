import assert from 'node:assert/strict';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sanitizeProjectObservation } from './project-create-observer.mjs';

const title = 'U-22 completes the same-lineage Workspace, Project, and Task journey through the real backend';
const statuses = new Set(['passed', 'failed', 'timedOut', 'skipped', 'interrupted']);
const specName = 'u22-task-detail-pilot.spec.ts';
// Reviewed positions in the exact generated U-22 overlay. Import staging preserves line numbers.
const reviewedLastLine = 2702;
const archiveLines = new Set([573, 581, 582, 585, 593, 594, 595, 600, 1722, 1726, 1729, 1730, 1731]);
const stages = new Set(['u22-lineage', 'owner-save', 'competing-owner-session', 'owner-stale-response',
  'owner-conflict-reload', 'viewer-allowed-read-and-denied-write', 'complete']);
const checkpointNames = [
  'initialVersion', 'ownerSaveStatus', 'persistedVersion', 'earlierVersionSent', 'competingSaveStatus', 'competingVersion',
  'staleStatus', 'conflictRecovered', 'viewerReadStatus', 'viewerWriteStatus', 'viewerWriteCsrfPresent',
  'viewerDenialLeftStateUnchanged',
];

function reviewedSourceLine(spec, destination, error) {
  if (!isAbsolute(destination)) return null;
  const staged = join(dirname(destination), 'restricted', 'tests', specName);
  if (spec.location?.file !== staged || basename(staged) !== specName) return null;
  const valid = line => Number.isSafeInteger(line) && line > 0 && line <= reviewedLastLine;
  if (error?.location?.file === staged && valid(error.location.line)) return error.location.line;
  if (typeof error?.stack !== 'string') return null;
  const paths = [staged, pathToFileURL(staged).href];
  for (const frame of error.stack.slice(0, 12_000).split('\n')) {
    if (!/^\s*at /u.test(frame)) continue;
    for (const path of paths) {
      const index = frame.lastIndexOf(path + ':');
      if (index < 1 || !/[ (]/u.test(frame[index - 1])) continue;
      const line = Number(/^(\d{1,4}):\d{1,4}\)?\s*$/u.exec(frame.slice(index + path.length + 1))?.[1]);
      if (valid(line)) return line;
    }
  }
  return null;
}

function failureCategory(result, error, sourceLine) {
  const message = typeof error?.message === 'string' ? error.message.slice(0, 12_000) : '';
  if (/viewport argument key ["“']interactive-widget["”'] not recognized and ignored/iu.test(message)) return 'viewport-console';
  if (/XMLHttpRequest cannot load[^\r\n]{0,512}\/api\/notifications(?:[/?#\s"'.]|$)/iu.test(message)) return 'notifications-xhr';
  if (archiveLines.has(sourceLine) || /U-22 (?:Project|Workspace) cleanup (?:archive|uses a real CSRF token)/u.test(message)) return 'archive';
  if (result.status === 'timedOut' || /\b(?:TimeoutError|Test timeout|Timeout \d+ms exceeded)\b/iu.test(message)) return 'timeout';
  if (sourceLine === 603 || /browser page errors/u.test(message)) return 'browser-page-errors';
  if (sourceLine === 604 || sourceLine === 2015 || /unexpected browser console errors/u.test(message)) return 'browser-console';
  if (sourceLine === 605 || sourceLine === 2006 || sourceLine === 2007 ||
    /unexpected failed API responses|scenario-expected failed API responses were not observed/u.test(message)) return 'api-diagnostics';
  return error ? 'other' : 'unknown';
}

function safeStrictFailures(spec, result, destination) {
  const errors = Array.isArray(result.errors) && result.errors.length ? result.errors.slice(0, 4) : [result.error];
  return errors.map(error => {
    const sourceLine = reviewedSourceLine(spec, destination, error);
    return { category: failureCategory(result, error, sourceLine), sourceLine };
  });
}

function safeAttachment(result, destination) {
  const attachment = result.attachments.find((entry) => entry.name === 'u22-task-detail-pilot-summary.json');
  if (!attachment) return null;
  let contents = attachment.body;
  if (!contents && attachment.path) {
    const root = realpathSync(dirname(destination));
    const source = realpathSync(attachment.path);
    const suffix = relative(root, source);
    if (suffix && suffix.split(sep)[0] !== '..' && resolve(root, suffix) === source) contents = readFileSync(source);
  }
  if (!contents) return null;
  try {
    const raw = JSON.parse(contents.toString('utf8'));
    if (!stages.has(raw.stage) || !['running', 'failed', 'checks-observed'].includes(raw.status)) return null;
    const checkpoints = Object.fromEntries(checkpointNames.flatMap((name) => {
      const value = raw.checkpoints?.[name];
      return typeof value === 'boolean' || Number.isSafeInteger(value) ? [[name, value]] : [];
    }));
    const projectCreate = raw.projectCreateObservation === undefined ? {} :
      { projectCreateObservation: sanitizeProjectObservation(raw.projectCreateObservation) };
    return {
      status: raw.status, stage: raw.stage, checkpoints, ...projectCreate,
      browserVersion: typeof raw.browserVersion === 'string' && /^[0-9.]+$/u.test(raw.browserVersion) ? raw.browserVersion : null,
    };
  } catch {
    return null;
  }
}

export default class U22SanitizedReporter {
  #discovered = 0;
  #attempts = [];

  onBegin(_config, suite) {
    this.#discovered = suite.allTests().length;
  }

  onTestEnd(spec, result) {
    const path = process.env.COGLATAS_U22_PILOT_RECEIPT ?? '';
    const project = spec.parent.project()?.name;
    const engine = ['chromium-desktop', 'webkit-desktop'].includes(project) ? project : null;
    const exactCase = spec.title === title;
    this.#attempts.push({
      exactCase,
      engine,
      outcome: statuses.has(result.status) ? result.status : 'unknown',
      retry: result.retry,
      diagnostic: isAbsolute(path) ? safeAttachment(result, path) : null,
      ...(exactCase && result.status !== 'passed' ? { strictFailures: safeStrictFailures(spec, result, path) } : {}),
    });
  }

  async onEnd(result) {
    const destination = process.env.COGLATAS_U22_PILOT_RECEIPT ?? '';
    assert.ok(isAbsolute(destination) && basename(destination) === 'browser-sanitized.json',
      'A fresh restricted run receipt is required.');
    const [attempt] = this.#attempts;
    const checks = attempt?.diagnostic?.checkpoints;
    const oneCasePassed = result.status === 'passed' && this.#discovered === 1 && this.#attempts.length === 1 &&
      attempt.exactCase && !!attempt.engine && attempt.outcome === 'passed' && attempt.retry === 0 &&
      attempt.diagnostic?.status === 'checks-observed' && attempt.diagnostic.stage === 'complete' &&
      typeof attempt.diagnostic.browserVersion === 'string' && checks?.ownerSaveStatus === 200 &&
      checks.competingSaveStatus === 200 && checks.staleStatus === 409 && checks.viewerReadStatus === 200 &&
      checks.viewerWriteStatus === 403 && checks.viewerDenialLeftStateUnchanged === true && checks.conflictRecovered === true;
    const receipt = {
      scope: 'optional real U-22 Task-detail diagnostic',
      status: oneCasePassed ? 'passed' : 'failed',
      discovered: this.#discovered, attempts: this.#attempts,
    };
    writeFileSync(destination, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' });
    return oneCasePassed ? undefined : { status: 'failed' };
  }
}
