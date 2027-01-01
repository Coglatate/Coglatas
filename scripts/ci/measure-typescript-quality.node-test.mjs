import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareTypescriptDebt, enforceTypescriptQuality, measureTypescript } from '../quality/measure-typescript-quality.mjs';

test('counts branches, nesting and separately scoped callbacks', () => {
  const sources = new Map([['a.ts', `function collect(values: number[]) {
    for (const value of values) {
      if (value && value > 1) return value;
    }
    return values.map(value => value ? value : 0);
  }`]]);
  const result = measureTypescript(sources);
  assert.deepEqual(result.functions.map(({ cyclomatic, cognitive }) => [cyclomatic, cognitive]), [[4, 4], [2, 1]]);
  assert.deepEqual(result.totals, { functions: 2, cyclomatic: 4, cognitive: 4, duplicateBlocks: 0 });
});

test('detects identical blocks across files and retains token differences', () => {
  const statements = Array.from({ length: 15 }, (_, index) => `sum += item.value + ${index};`).join('\n');
  const block = name => `function ${name}(item: Item) {\nlet sum = 0;\n${statements}\nreturn sum;\n}`;
  const sources = new Map([['b.ts', block('b').replace('let sum', '// comment\nlet sum')],
    ['a.ts', block('a')], ['c.ts', block('c').replace('item.value', 'item.different')]]);
  const result = measureTypescript(sources);
  assert.equal(result.totals.duplicateBlocks, 2);
  assert.deepEqual(result.duplicateBlocks[0].occurrences.map(value => value.path), ['a.ts', 'b.ts']);
  assert.deepEqual(result, measureTypescript(new Map([...sources].toReversed())));
});

test('rejects missing sources, parser failures and incomplete or invalid limits', () => {
  assert.throws(() => measureTypescript(new Map()));
  assert.throws(() => measureTypescript(new Map([['a.ts', 'function broken(']])));
  const report = measureTypescript(new Map([['a.ts', 'function branch(x: number) { return x ? 1 : 2; }']]));
  assert.throws(() => enforceTypescriptQuality(report, { cyclomatic: 4 }));
  assert.throws(() => enforceTypescriptQuality(report, { cyclomatic: '4', cognitive: 4, duplicateBlocks: 0 }));
  assert.deepEqual(enforceTypescriptQuality(report, { cyclomatic: 2, cognitive: 1, duplicateBlocks: 0 }), []);
  assert.deepEqual(enforceTypescriptQuality(report, { cyclomatic: 1, cognitive: 0, duplicateBlocks: 0 }),
    ['cyclomatic', 'cognitive']);
});

test('grandfathers existing debt and rejects a new over-limit function below the existing maximum', () => {
  const oldFunction = 'function existing(x: number) { if (x) { if (x > 1) return x; } }';
  const fresh = 'function fresh(x: number) { if (x) return x; }';
  const measure = text => measureTypescript(new Map([['a.ts', text]]));
  const limits = { cyclomatic: 1, cognitive: 1, duplicateBlocks: 0 };
  const baseline = measure(oldFunction);
  assert.deepEqual(compareTypescriptDebt(baseline, measure('\n' + oldFunction), limits), []);
  assert.deepEqual(compareTypescriptDebt(baseline, measure(fresh + '\n' + oldFunction), limits)
    .map(row => row.subject[0]), ['cyclomatic']);
  assert.deepEqual(compareTypescriptDebt(baseline, measure('function existing(x: number) { return x; }'), limits), []);
});

test('rejects an additional duplicate occurrence while preserving existing occurrences', () => {
  const body = Array.from({ length: 16 }, (_, index) => `sum += item.value + ${index};`).join('\n');
  const block = name => `function ${name}(item: Item) {\nlet sum = 0;\n${body}\nreturn sum;\n}`;
  const original = new Map([['a.ts', block('a')], ['b.ts', block('b')]]);
  const baseline = measureTypescript(original);
  const limits = { cyclomatic: 25, cognitive: 15, duplicateBlocks: 0 };
  assert.deepEqual(compareTypescriptDebt(baseline, baseline, limits), []);
  assert.deepEqual(compareTypescriptDebt(baseline, measureTypescript(new Map([...original, ['c.ts', block('c')]])), limits)
    .map(row => [row.subject[0], row.added]), [['duplicateBlocks', 1]]);
});
