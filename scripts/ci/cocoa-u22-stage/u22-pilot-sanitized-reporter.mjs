import assert from 'node:assert/strict';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';

const title = 'U-22 completes the same-lineage Workspace, Project, and Task journey through the real backend';
const statuses = new Set(['passed', 'failed', 'timedOut', 'skipped', 'interrupted']);
const stages = new Set(['u22-lineage', 'owner-save', 'competing-owner-session', 'owner-stale-response',
  'owner-conflict-reload', 'viewer-allowed-read-and-denied-write', 'complete']);
const checkpointNames = [
  'initialVersion', 'ownerSaveStatus', 'persistedVersion', 'earlierVersionSent', 'competingSaveStatus', 'competingVersion',
  'staleStatus', 'conflictRecovered', 'viewerReadStatus', 'viewerWriteStatus', 'viewerWriteCsrfPresent',
  'viewerDenialLeftStateUnchanged',
];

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
    return {
      status: raw.status, stage: raw.stage, checkpoints,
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
    this.#attempts.push({
      exactCase: spec.title === title,
      engine,
      outcome: statuses.has(result.status) ? result.status : 'unknown',
      retry: result.retry,
      diagnostic: isAbsolute(path) ? safeAttachment(result, path) : null,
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
