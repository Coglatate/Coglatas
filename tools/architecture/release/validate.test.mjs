import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { identity, validate } from './validate.mjs';

const fixture = JSON.parse(readFileSync(new URL('../../../architecture/release/candidate.json', import.meta.url)));

test('ARCH-012 accepts the pinned composition and an epoch-compatible rollback', () => {
  assert.deepEqual(validate(fixture), []);
  const reordered = Object.fromEntries(Object.entries(fixture).reverse());
  assert.equal(identity(reordered), fixture.candidate.inputs);
});

const cases = [
  ['missing component', b => b.lock.pop(), 'component set mismatch'],
  ['duplicate component', b => b.manifest.components.push(b.manifest.components[0]), 'duplicate component'],
  ['unknown field', b => { b.lock[0].extra = true; }, 'invalid field $.lock[0].extra'],
  ['version incompatibility', b => { b.matrix.supported[2].epochs = [3]; }, 'incompatible contract'],
  ['artifact digest mismatch', b => { b.evidence[0].digest = b.evidence[1].digest; }, 'evidence subject mismatch'],
  ['missing test evidence', b => delete b.evidence[0].tests, 'invalid field $.evidence[0].tests'],
  ['wrong evidence result', b => { b.evidence[0].result = 'skipped'; }, 'invalid field $.evidence[0].result'],
  ['drifted revision', b => { b.lock[0].source.oid = 'e'.repeat(40); }, 'lock drift consumer'],
  ['wrong object format', b => { b.lock[1].source.algorithm = 'sha1'; }, 'source algorithm mismatch'],
  ['trailing newline', b => { b.lock[1].digest += '\n'; }, 'invalid field $.lock[1].digest'],
  ['invalid direction', b => {
    b.manifest.components[1].dependencies.push('consumer');
    b.lock[1].dependencies.push('consumer');
  }, 'unsupported dependency contract -> consumer'],
  ['unsupported migration', b => { b.migrations.steps[0].from = 0; }, 'unsupported migration'],
  ['missing migration', b => b.migrations.steps.pop(), 'unreachable migration target'],
  ['wrong migration owner', b => { b.migrations.steps[0].owner = 'contract'; }, 'migration ownership mismatch'],
  ['unsafe database downgrade', b => { b.matrix.supported[1].epochs = [1]; }, 'incompatible rollback contract'],
  ['unsafe consumer downgrade', b => b.matrix.pairs.shift(), 'unsupported rollback dependency'],
  ['reuse version for new bytes', b => { b.candidate.rollback[0].digest = b.lock[1].digest; }, 'incompatible rollback consumer']
];
for (const [name, mutate, expected] of cases) {
  test('ARCH-012 rejects ' + name + ' even after computing a new candidate identity', () => {
    const bundle = structuredClone(fixture);
    mutate(bundle);
    bundle.candidate.inputs = identity(bundle);
    const errors = validate(bundle);
    assert.ok(errors.some(error => error.startsWith(expected)), JSON.stringify(errors));
  });
}

test('ARCH-012 binds test evidence to the candidate', () => {
  const bundle = structuredClone(fixture);
  bundle.evidence[0].tests = bundle.evidence[0].sbom;
  assert.deepEqual(validate(bundle), ['candidate identity mismatch']);
});

test('ARCH-012 checks a separately pinned identity after a coherent replacement', () => {
  const bundle = structuredClone(fixture);
  bundle.evidence[0].tests = bundle.evidence[0].sbom;
  bundle.candidate.inputs = identity(bundle);
  assert.deepEqual(validate(bundle, fixture.candidate.inputs), ['unexpected candidate']);
});

for (const [index, algorithm, width] of [[0, 'sha1', 40], [1, 'sha256', 64]]) {
  test('ARCH-012 rejects the null ' + algorithm + ' object in every source identity', () => {
    const bundle = structuredClone(fixture);
    const sections = ['manifest.components', 'lock', 'evidence', 'candidate.rollback'];
    for (const rows of [bundle.manifest.components, bundle.lock, bundle.evidence, bundle.candidate.rollback]) {
      assert.equal(rows[index].source.algorithm, algorithm);
      rows[index].source.oid = '0'.repeat(width);
    }
    bundle.candidate.inputs = identity(bundle);
    assert.deepEqual(validate(bundle), sections.map(section =>
      'invalid field $.' + section + '[' + index + '].source.oid'));
  });
}
