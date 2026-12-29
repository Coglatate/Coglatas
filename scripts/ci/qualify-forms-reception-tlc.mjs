import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const [jarArgument, java = 'java', mode, ...extra] = process.argv.slice(2);
if (!jarArgument || (mode !== undefined && mode !== '--extended') || extra.length) {
  throw new Error('Supply the qualified TLC v1.8.0 jar and optionally a Java executable and --extended.');
}
const jar = resolve(jarArgument);
const sha256 = createHash('sha256').update(readFileSync(jar)).digest('hex');
if (sha256 !== 'b6cd3c359d6b9f5ee8af6699fb8e0e87606cbbff644954fbe79fd8f4b68da6f7') {
  throw new Error('TLC jar does not match the qualified v1.8.0 distribution.');
}

const fixtures = fileURLToPath(new URL('../../tests/ci/', import.meta.url));
const model = 'FormsReceptionCommit.tla';
const qualificationCases = [
  {
    config: 'FormsReceptionCommit.cfg',
    exit: 0,
    evidence: [
      /Model checking completed\. No error has been found/,
      /157 states generated, 157 distinct states found, 0 states left on queue/,
      /depth of the complete state graph search is 9\./,
    ],
  },
  {
    config: 'FormsReceptionCommitAfterClose.cfg',
    exit: 12,
    evidence: [
      /Invariant CommitRequiresOpen is violated/,
      /State 6:[\s\S]*?receptionOpen = FALSE[\s\S]*?kind \|-> "close"[^\r\n]*\r?\n\s*\[kind \|-> "accept"/,
    ],
  },
  {
    config: 'FormsReceptionCommitWitness.cfg',
    exit: 12,
    evidence: [
      /Invariant NoClosedReplayWitness is violated/,
      /State 8:[\s\S]*?receptionOpen = FALSE[\s\S]*?kind \|-> "close"[^\r\n]*\r?\n\s*\[kind \|-> "begin"[^\r\n]*\r?\n\s*\[kind \|-> "replay"/,
    ],
  },
];

if (mode === '--extended') {
  qualificationCases.push({
    config: 'FormsReceptionCommitExtended.cfg',
    exit: 0,
    evidence: [
      /Model checking completed\. No error has been found/,
      /134627 states generated, 134627 distinct states found, 0 states left on queue/,
      /depth of the complete state graph search is 19\./,
    ],
  });
}

for (const { config, exit, evidence } of qualificationCases) {
  const work = mkdtempSync(join(tmpdir(), 'coglatas-tlc-reception-'));
  try {
    for (const file of [model, config]) copyFileSync(join(fixtures, file), join(work, file));
    const result = spawnSync(java, [
      '-XX:+UseParallelGC', '-Xmx256m', '-cp', jar, 'tlc2.TLC', '-workers', '1',
      '-seed', '3243', '-fp', '0', '-config', config, model,
    ], { cwd: work, encoding: 'utf8', timeout: config === 'FormsReceptionCommitExtended.cfg' ? undefined : 30_000 });
    if (result.error) throw result.error;
    const output = result.stdout + result.stderr;
    console.log(output.trimEnd());
    if (result.status !== exit || evidence.some(pattern => !pattern.test(output))) {
      throw new Error(`${config} did not produce its qualified TLC result (exit ${result.status}).`);
    }
  } finally {
    rmSync(work, { recursive: true });
  }
}
