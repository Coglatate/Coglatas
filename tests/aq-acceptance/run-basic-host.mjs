import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { closeSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { scopeForProfile, validatedBrowserFailureSummary, verifyBrowserReceipt } from './basic-ci-evidence.mjs';

const sha = /^[0-9a-f]{40}$/;
const image = /^sha256:[0-9a-f]{64}$/;
const source = process.env.GITHUB_SHA;
const head = process.env.PR_HEAD_SHA;
const run = process.env.GITHUB_RUN_ID;
const attempt = process.env.GITHUB_RUN_ATTEMPT;
const profile = process.env.AQ_BROWSER_PROFILE ?? 'basic';
const scope = scopeForProfile(profile);
const output = resolve('artifacts/aq-basic-browser/receipt.json');
mkdirSync(resolve('artifacts/aq-basic-browser'), { recursive: true });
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
  const root = resolve(process.env.AQ_ARTIFACT_ROOT);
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

  const control = mkdtempSync(join(resolve(process.env.RUNNER_TEMP), 'aq-basic-browser-'));
  for (const name of ['home', 'tmp', 'diagnostics']) mkdirSync(join(control, name), { mode: 0o700 });
  const password = 'AqBrowser!' + randomBytes(24).toString('hex');
  const adminPassword = 'AqOwner!' + randomBytes(24).toString('hex');
  const securityPassword = 'AqSecurity!' + randomBytes(24).toString('hex');
  for (const value of [password, password + ':recipient', adminPassword, securityPassword]) console.log('::add-mask::' + value);
  const composeFiles = ['infra/compose/test/real-backend-smoke.yml'];
  if (profile === 'cross-tenant') {
    composeFiles.push('infra/compose/security/security.yml', 'infra/compose/test/aq-cross-tenant-browser.yml');
  } else {
    composeFiles.push('infra/compose/test/aq-basic-browser.yml');
    if (profile === 'workspace-survey') composeFiles.push('infra/compose/test/aq-workspace-survey-browser.yml');
  }
  const env = { ...process.env,
    AQ_BASIC_UID: String(process.getuid()), AQ_BASIC_GID: String(process.getgid()),
    AQ_BASIC_CONTROL_DIR: control, TARGET_SHA: source,
    COGLATAS_BROWSER_SMOKE_EMAIL: 'e2e-user@example.test', COGLATAS_BROWSER_SMOKE_PASSWORD: password,
    COGLATAS_SEED_ADMIN_PASSWORD: adminPassword, COGLATAS_SECURITY_CI_PASSWORD: securityPassword,
    AQ_BROWSER_PROFILE: profile, SYNCFUSION_LICENSE: 'artifact-reuse-no-build',
    AQ_WORKSPACE_BROWSER_DATABASE: 'coglatas_taskv1_migration_' + randomBytes(16).toString('hex'),
    FUNCTIONAL_COMPOSE_PROJECT_NAME: 'coglatas-aq-' + profile + '-' + run + '-' + attempt,
    FUNCTIONAL_COMPOSE_FILES: composeFiles.join(','),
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
    browser = JSON.parse(read(browserPath));
    const allowed = /^(ADMISSION|FIXTURE_(LOGIN|SCOPE|TENANT|WORKSPACE|PROJECT|GRANTS|EVENTS|PUBLIC|FEEDBACK|POSITIVE_CONTROL|AUTHORIZATION_SETTLE)|BROWSER_(AUTHORING|PUBLIC|PROTECTED|CROSS-TENANT|WORKSPACE-SURVEY))$/;
    if (allowed.test(browser.phase)) receipt.browserPhase = browser.phase;
    if (browser.qualification === 'INCOMPLETE') {
      const failure = validatedBrowserFailureSummary(browser.browserFailure, profile);
      if (failure) receipt.browserFailure = failure;
    }
    const status = browser.httpStatus;
    if (status && [status.expected, status.observed].every(value => Number.isInteger(value) && value >= 100 && value <= 599))
      receipt.httpStatus = { expected: status.expected, observed: status.observed };
  } catch { /* A missing private result never supplies acceptance evidence. */ }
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
  const count = verifyBrowserReceipt(browser, profile);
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
  console.log('AQ basic browser: ' + receipt.qualification + (receipt.browserPhase ? '; browser phase: ' + receipt.browserPhase : '')
    + (receipt.httpStatus ? '; fixture HTTP expected/observed: ' + receipt.httpStatus.expected + '/' + receipt.httpStatus.observed : ''));
  if (receipt.browserFailure) {
    console.log('AQ browser failure: ' + receipt.browserFailure.suite + '; ' + receipt.browserFailure.reason);
    for (const item of receipt.browserFailure.failures)
      console.log('AQ failed case: ' + item.project + '; ' + item.title + '; ' + item.status
        + (item.line === undefined ? '' : '; test source line: ' + item.line)
        + (item.checkpoint === undefined ? '' : '; checkpoint: ' + item.checkpoint)
        + (item.httpStatus === undefined ? '' : '; workspace draft HTTP: ' + item.httpStatus)
        + (item.activation === undefined ? '' : '; event activation: ' + JSON.stringify(item.activation))
        + (item.archiveActivation === undefined ? '' : '; group archive activation: ' + JSON.stringify(item.archiveActivation))
        + (item.restoreActivation === undefined ? '' : '; group restore activation: ' + JSON.stringify(item.restoreActivation)));
  }
}
