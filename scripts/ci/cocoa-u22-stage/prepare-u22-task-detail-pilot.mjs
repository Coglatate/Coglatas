import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const lane = realpathSync(dirname(fileURLToPath(import.meta.url)));
export const reviewedSmokeBlob = 'be84e59e9c4266eee65105884e5ac54c9f089607';
const smoke = 'tests/ui/real-backend-smoke.spec.ts';
const u22 = "  test('U-22 completes the same-lineage Workspace, Project, and Task journey through the real backend'";
const following = "  test('keeps authenticated HTTP requests available when the Hub cannot connect'";

function replaceOnce(text, from, to) {
  const start = text.indexOf(from);
  assert.ok(start >= 0 && text.indexOf(from, start + from.length) < 0, 'U-22 insertion anchor differs from the reviewed spec.');
  return text.slice(0, start) + to + text.slice(start + from.length);
}

export function assemblePilot(source, fragment) {
  const clean = source.replaceAll('\r\n', '\n');
  const firstCase = clean.indexOf("  test('exercises mandatory authenticated MVP0 flows through ASP.NET Core backend'");
  const start = clean.indexOf(u22);
  const end = clean.indexOf(following, start);
  const helpers = clean.indexOf('\nasync function loginAndVerifySession(', end);
  assert.ok(firstCase >= 0 && start > firstCase && end > start && helpers > end, 'Reviewed smoke boundaries differ.');

  // Keep the existing isolated smoke admission. This generated one-case diagnostic chooses its own two-engine allowlist.
  let prefix = clean.slice(0, firstCase);
  const hookStart = prefix.indexOf('  test.beforeEach(async ({}, testInfo) => {');
  const hookEnd = prefix.indexOf('\n  });', hookStart);
  assert.ok(hookStart >= 0 && hookEnd > hookStart);
  prefix = prefix.slice(0, hookStart) + [
    '  test.beforeEach(async ({}, testInfo) => {',
    '    if (process.env.COGLATAS_U22_TASK_DETAIL_PILOT_EVIDENCE !== "1") throw new Error("Approve and enable the isolated U-22 diagnostic explicitly.");',
    '    expect(["chromium-desktop", "webkit-desktop"]).toContain(testInfo.project.name);',
    '    expect(testInfo.retry).toBe(0);',
    '    const origin = new URL(String(testInfo.project.use.baseURL));',
    '    expect(origin.protocol).toBe("http:");',
    '    expect(origin.hostname).toBe("127.0.0.1");',
    '  });', '',
  ].join('\n');

  let journey = clean.slice(start, end);
  journey = replaceOnce(journey, " => {\n    const evidence: SmokeEvidence", " => {\n    test.setTimeout(180_000);\n    const evidence: SmokeEvidence");
  journey = replaceOnce(journey, '    const suffix = randomUUID()', [
    '    const expectedPilotFailures: SmokeFailedApiResponse[] = [];',
    '    const pilot: U22PilotReceipt = { status: "running", stage: "u22-lineage", checkpoints: {} };',
    '    const suffix = randomUUID()',
  ].join('\n'));
  journey = replaceOnce(journey, "      await expect(page.getByTestId('task-current-phase')).toHaveText('Backlog');\n    } finally {", [
    "      await expect(page.getByTestId('task-current-phase')).toHaveText('Backlog');",
    '      expect(createdWorkspaceId && createdProjectId && createdTaskId).toBeTruthy();',
    '      if (!createdWorkspaceId || !createdProjectId || !createdTaskId) throw new Error("Missing U-22 lineage.");',
    '      await exerciseU22TaskDetailPilot(page, evidence, {',
    '        workspaceId: createdWorkspaceId, workspaceName, projectId: createdProjectId, taskId: createdTaskId,',
    '      }, pilot, expectedPilotFailures);',
    '      expect(executionRunRequests, "Pilot remains policy-only.").toEqual([]);',
    '      pilot.status = "checks-observed";',
    '    } finally {',
    '      if (pilot.status !== "checks-observed") pilot.status = "failed";',
    '      await testInfo.attach("u22-task-detail-pilot-summary.json", {',
    '        body: JSON.stringify({ ...pilot, engine: testInfo.project.name, browserVersion: page.context().browser()?.version() }, null, 2),',
    '        contentType: "application/json",',
    '      });',
  ].join('\n'));
  journey = replaceOnce(journey, '      expectUnexpectedConsoleErrors(evidence);\n      expectUnexpectedApiFailures(evidence);',
    '      expectUnexpectedConsoleErrors(evidence, expectedPilotFailures);\n      expectUnexpectedApiFailures(evidence, expectedPilotFailures);');

  const output = prefix + journey + '});\n' + clean.slice(helpers) + '\n' + fragment.trim() + '\n';
  assert.equal([...output.matchAll(/^\s*test\('/gmu)].length, 1, 'The overlay must declare only the optional U-22 journey.');
  return output;
}

export function readReviewedSmoke(repo, revision) {
  assert.match(revision, /^[a-f0-9]{40}$/u, 'Supply the exact qualification source SHA.');
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
  assert.equal(git('rev-parse', revision + '^{commit}').trim(), revision);
  assert.equal(git('rev-parse', revision + ':' + smoke).trim(), reviewedSmokeBlob,
    'Maintained U-22 smoke changed. Review and requalify the diagnostic anchors.');
  return git('show', revision + ':' + smoke);
}

function prepare() {
  const [repo, revision, output, ...extra] = process.argv.slice(2);
  assert.ok(repo && revision && output && !extra.length, 'Usage: node prepare-u22-task-detail-pilot.mjs <Git checkout> <exact SHA> <new path in this evidence lane>');
  const target = resolve(output);
  const parent = realpathSync(dirname(target));
  assert.ok(parent === lane || parent.startsWith(lane + sep), 'Generate evidence only within this lane.');
  assert.ok(target.endsWith('.spec.ts'), 'Evidence output must be a named Playwright spec.');
  const source = readReviewedSmoke(repo, revision);
  const fragment = readFileSync(resolve(lane, 'u22-task-detail-pilot.fragment.ts'), 'utf8');
  writeFileSync(target, assemblePilot(source, fragment), { flag: 'wx' });
  console.log('Prepared one optional U-22 evidence overlay. Review and stage it only in an isolated authorized test checkout.');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try { prepare(); }
  catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
