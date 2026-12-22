import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const playwright = fileURLToPath(new URL('../../node_modules/@playwright/test/cli.js', import.meta.url));
const api = new URL('../../node_modules/@playwright/test/index.mjs', import.meta.url).href;
const adapter = new URL('./playwright-shard-capture.mjs', import.meta.url).href;
const fixture = mkdtempSync(join(tmpdir(), 'coglatas-reporter-trial-'));

try {
  writeFileSync(join(fixture, 'playwright.config.mjs'), `
    export default { testDir: '.', retries: 0, workers: 1, reporter: './reporter.mjs' };
  `);
  writeFileSync(join(fixture, 'reporter.mjs'), `
    import { UnverifiedShardCapture } from ${JSON.stringify(adapter)};
    export default class Reporter extends UnverifiedShardCapture {
      printsToStdio() { return true; }
      onEnd(result) {
        const outcome = super.onEnd(result);
        try {
          const snapshot = this.snapshot({
            metadata: { sourceSha: 'a'.repeat(40), index: 1, runId: 1, runAttempt: 1, frontendArtifactId: 1 },
            independentlyDiscoveredFullTests: [
              ...this.discovered, { id: 'synthetic.other-shard', expectedStatus: 'passed' },
            ],
          });
          if (snapshot.requiredCheckQualified || this.results.length !== 2) {
            throw new Error('Unexpected synthetic qualification.');
          }
          process.stdout.write('REPORTER_FIXTURE_ACCEPTED\\n');
        } catch {
          process.stdout.write('REPORTER_FIXTURE_REFUSED\\n');
          return { status: 'failed' };
        }
        return outcome;
      }
    }
  `);

  for (const [secondTest, exitCode, verdict] of [
    ["test.skip('declared skip', () => {});", 0, 'ACCEPTED'],
    ["test('unexpected runtime skip', () => { test.skip(); });", 1, 'REFUSED'],
  ]) {
    writeFileSync(join(fixture, 'check.spec.mjs'), `
      import { test, expect } from ${JSON.stringify(api)};
      test('synthetic passing case', () => expect(1).toBe(1));
      ${secondTest}
    `);
    const result = spawnSync(process.execPath, [playwright, 'test', '--config', join(fixture, 'playwright.config.mjs')], {
      timeout: 30_000, killSignal: 'SIGKILL', encoding: 'utf8', windowsHide: true, maxBuffer: 1024 * 1024,
    });
    assert.equal(result.error, undefined);
    assert.equal(result.status, exitCode);
    assert.equal(result.stdout.trim(), 'REPORTER_FIXTURE_' + verdict);
  }
  console.log('Native synthetic reporter accepted the declared skip and refused a runtime-only skip.');
} finally {
  rmSync(fixture, { recursive: true, force: true });
}
