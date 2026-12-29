import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyFormsTlcJar } from './verify-forms-tlc-jar.mjs';

const [jarArgument, java = 'java'] = process.argv.slice(2);
if (!jarArgument) throw new Error('Supply the qualified TLC jar or cache directory and optionally a Java executable.');
const jar = verifyFormsTlcJar(jarArgument);

const fixtures = fileURLToPath(new URL('../../tests/ci/', import.meta.url));
for (const { model, config, exit, evidence } of [
  {
    model: 'FormsMultipleChoiceTally.tla',
    config: 'FormsMultipleChoiceTally.cfg',
    exit: 0,
    evidence: [/Model checking completed\. No error has been found/, /137 states generated, 73 distinct states found, 0 states left on queue/],
  },
  {
    model: 'FormsMultipleChoiceTally.tla',
    config: 'FormsMultipleChoiceTallyDropped.cfg',
    exit: 12,
    evidence: [/Invariant CountInvariant is violated/, /responses = <<\{"A", "B"\}>>/, /counts = \[A \|-> 1, B \|-> 0, C \|-> 0\]/],
  },
  {
    model: 'FormsSingleChoiceTally.tla',
    config: 'FormsSingleChoiceTally.cfg',
    exit: 0,
    evidence: [/Model checking completed\. No error has been found/, /67 states generated, 40 distinct states found, 0 states left on queue/],
  },
  {
    model: 'FormsSingleChoiceTally.tla',
    config: 'FormsSingleChoiceTallyDropped.cfg',
    exit: 12,
    evidence: [/Invariant CountInvariant is violated/, /responses = <<"B">>/, /counts = \[A \|-> 0, B \|-> 0, C \|-> 0\]/],
  },
]) {
  const work = mkdtempSync(join(tmpdir(), 'coglatas-tlc-'));
  try {
    for (const file of [model, config]) copyFileSync(join(fixtures, file), join(work, file));
    const result = spawnSync(java, [
      '-XX:+UseParallelGC', '-Xmx256m', '-cp', jar, 'tlc2.TLC', '-workers', '1',
      '-seed', '3243', '-fp', '0', '-config', config, model,
    ], { cwd: work, encoding: 'utf8', timeout: 30_000 });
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
