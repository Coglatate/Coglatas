import assert from 'node:assert/strict';
import { test } from 'node:test';
import { enforceTypescriptQuality, measureTypescript } from '../quality/measure-typescript-quality.mjs';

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
