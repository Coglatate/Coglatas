import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { closeSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { phases, profiles, validDismissEvidence, validShareAccessEvidence, validSharePanelEvidence, validIssueAbortEvidence, validTemplateSaveAbortEvidence, validTransportFailure,
  verifySharedRegistrationReceipt } from './shared-registration-browser-evidence.mjs';

const sha = /^[0-9a-f]{40}$/;
const image = /^sha256:[0-9a-f]{64}$/;
const source = process.env.GITHUB_SHA;
const head = process.env.PR_HEAD_SHA;
const run = process.env.GITHUB_RUN_ID;
const attempt = process.env.GITHUB_RUN_ATTEMPT;
const scope = 'ISOLATED_SHARED_REGISTRATION_REAL_BROWSER';
const output = resolve('artifacts/shared-registration-browser/receipt.json');
mkdirSync(resolve('artifacts/shared-registration-browser'), { recursive: true });
let receipt = { schemaVersion: 1, qualification: 'INCOMPLETE', release: 'RELEASE_NO_GO' };
let phase = 'ADMISSION';
let fd;
const git = args => execFileSync('git', args, { encoding: 'utf8' }).trim();
const read = path => readFileSync(path, 'utf8').trim();
try {
  assert.equal(process.env.COGLATAS_REUSE_PREBUILT_APP_IMAGE, '1');
  assert.match(source, sha);
  assert.match(head, sha);
  assert.match(run, /^[1-9][0-9]*$/);
  assert.match(attempt, /^[1-9][0-9]*$/);
  assert.equal(git(['rev-parse', 'HEAD']), source);
  const root = resolve(process.env.SHARED_REGISTRATION_ARTIFACT_ROOT);
  assert.ok(root.startsWith(resolve(process.env.RUNNER_TEMP) + '/'));
  assert.equal(read(join(root, 'source-sha')), source);
  assert.equal(read(join(root, 'pr-head-sha')), head);
  assert.equal(read('artifacts/ci/dotnet-build-sha'), source);
  assert.equal(execFileSync('tar', ['-xOf', join(root, 'frontend-build-artifacts.tar'),
    'artifacts/ci/frontend-build-sha'], { encoding: 'utf8' }).trim(), source);
  assert.equal(read(join(root, 'runtime-image-name')), 'coglatas-pr-functional:' + source);
  if (process.env.GITHUB_EVENT_NAME === 'pull_request')
    assert.deepEqual(git(['show', '-s', '--format=%P', 'HEAD']).split(' ').slice(1), [head]);
  else {
    assert.equal(process.env.GITHUB_EVENT_NAME, 'merge_group');
    assert.equal(source, head);
  }
  assert.match(process.env.COGLATAS_REUSE_PREBUILT_APP_IMAGE_ID, image);
  assert.match(process.env.COGLATAS_REUSE_PREBUILT_APP_ENGINE_ID, image);

  const control = mkdtempSync(join(resolve(process.env.RUNNER_TEMP), 'shared-registration-browser-'));
  for (const name of ['home', 'tmp', 'diagnostics']) mkdirSync(join(control, name), { mode: 0o700 });
  const password = 'SharedGuest!' + randomBytes(24).toString('hex');
  const adminPassword = 'SharedOwner!' + randomBytes(24).toString('hex');
  for (const value of [password, adminPassword]) console.log('::add-mask::' + value);
  const env = { ...process.env,
    SHARED_REGISTRATION_UID: String(process.getuid()), SHARED_REGISTRATION_GID: String(process.getgid()),
    SHARED_REGISTRATION_CONTROL_DIR: control, TARGET_SHA: source,
    COGLATAS_BROWSER_SMOKE_EMAIL: 'e2e-user@example.test', COGLATAS_BROWSER_SMOKE_PASSWORD: password,
    COGLATAS_SEED_ADMIN_PASSWORD: adminPassword, SHARED_REGISTRATION_GUEST_PASSWORD: password,
    SYNCFUSION_LICENSE: 'artifact-reuse-no-build',
    FUNCTIONAL_COMPOSE_PROJECT_NAME: 'coglatas-shared-registration-' + run + '-' + attempt,
    FUNCTIONAL_COMPOSE_FILES: 'infra/compose/test/real-backend-smoke.yml,infra/compose/test/shared-registration-browser.yml',
    COGLATAS_FUNCTIONAL_TOOL_SHA: source, FUNCTIONAL_DIAGNOSTIC_DIR: join(control, 'diagnostics'),
  };
  for (const key of ['COGLATAS_REAL_BACKEND_MOBILE', 'COGLATAS_FUNCTIONAL_DOMAIN', 'COGLATAS_REAL_BACKEND_P0_SETUP'])
    delete env[key];
  phase = 'HARNESS';
  fd = openSync(join(control, 'harness.private.log'), 'wx', 0o600);
  const child = spawn('bash', ['scripts/ci/functional-compose-harness.sh'], { env, stdio: ['ignore', fd, fd] });
  const interrupt = () => child.kill('SIGINT');
  const terminate = () => child.kill('SIGTERM');
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', terminate);
  let outcome;
  try {
    outcome = await new Promise((ok, fail) => {
      child.once('error', fail);
      child.once('close', (code, signal) => ok({ code, signal }));
    });
  } finally {
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', terminate);
    closeSync(fd);
    fd = undefined;
  }
  let browser;
  try {
    const browserPath = join(control, 'result.json');
    const stat = lstatSync(browserPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size <= 65536 && stat.uid === process.getuid());
    assert.ok((stat.mode & 0o777) === 0o600 && stat.nlink === 1);
    browser = JSON.parse(read(browserPath));
    if (['ADMISSION', 'FIXTURE_LOGIN', 'RECEIPT', 'CLEANUP', ...phases].includes(browser.phase))
      receipt.browserPhase = browser.phase;
    if (profiles.includes(browser.profile)) receipt.browserProfile = browser.profile;
    if (validTransportFailure(browser.phase, browser.transportFailure)) receipt.transportFailure = browser.transportFailure;
    if (validDismissEvidence(browser.phase, browser.dismissEvidence)) receipt.dismissEvidence = browser.dismissEvidence;
    if (validShareAccessEvidence(browser.phase, browser.shareAccessEvidence)) receipt.shareAccessEvidence = browser.shareAccessEvidence;
    if (validSharePanelEvidence(browser.phase, browser.sharePanelEvidence)) receipt.sharePanelEvidence = browser.sharePanelEvidence;
    if (validIssueAbortEvidence(browser.phase, browser.transportFailure, browser.issueAbortEvidence))
      receipt.issueAbortEvidence = browser.issueAbortEvidence;
    if (validTemplateSaveAbortEvidence(browser.phase, browser.transportFailure, browser.templateSaveAbortEvidence))
      receipt.templateSaveAbortEvidence = browser.templateSaveAbortEvidence;
  } catch { browser = undefined; } // Invalid or missing private results cannot supply evidence.
  phase = 'RECEIPT';
  assert.equal(outcome.signal, null);
  assert.equal(outcome.code, 0, 'Harness failure or incomplete cleanup');
  const records = read(join(control, 'harness.private.log')).split(/\r?\n/)
    .filter(line => line.startsWith('FUNCTIONAL_IMAGE_REUSE '));
  assert.equal(records.length, 1);
  const binding = JSON.parse(records[0].slice('FUNCTIONAL_IMAGE_REUSE '.length));
  assert.equal(binding.sourceSha, source);
  assert.equal(binding.toolSourceClaim, source);
  assert.equal(binding.expectedProducerImageId, process.env.COGLATAS_REUSE_PREBUILT_APP_IMAGE_ID);
  assert.equal(binding.engineImageId, process.env.COGLATAS_REUSE_PREBUILT_APP_ENGINE_ID);
  assert.equal(binding.beforeProbeVerified, true);
  assert.equal(binding.afterProbeVerified, true);
  assert.equal(binding.suiteExitCode, 0);
  const count = verifySharedRegistrationReceipt(browser, source);
  receipt = { schemaVersion: 1, qualification: 'BOUNDED_PASS', release: 'RELEASE_NO_GO',
    scope, sourceSha: source, reviewedHeadSha: head,
    runId: run, attempt, cases: browser.cases, passed: count, cleanupSucceeded: true,
    producerImageId: binding.expectedProducerImageId, engineImageId: binding.engineImageId,
    imageBeforeAfterVerified: true };
} catch {
  receipt.phase = phase;
  process.exitCode = 1;
} finally {
  if (fd !== undefined) closeSync(fd);
  writeFileSync(output, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log('Shared registration browser: ' + receipt.qualification
    + (receipt.browserPhase ? '; phase: ' + receipt.browserPhase : '')
    + (receipt.transportFailure ? '; transport: ' + receipt.transportFailure : '')
    + (receipt.browserProfile ? '; profile: ' + receipt.browserProfile : ''));
}
