import * as fc from 'fast-check';
import { expect, test } from 'vitest';
import { reordered } from './aq-reorder';

const runtime = globalThis as typeof globalThis & { process?: { env: Record<string, string | undefined> } };
const propertyRuns = runtime.process?.env['COGLATAS_EXTENDED_PROPERTIES'] === '1' ? 512 : 80;

const cases = fc.record({
  ids: fc.uniqueArray(fc.integer(), { minLength: 2, maxLength: 10 }),
  moves: fc.array(fc.tuple(fc.nat(31), fc.nat(31)), { minLength: 1, maxLength: 20 }),
});

function compare(mutate: boolean) {
  return fc.property(cases, ({ ids, moves }) => {
    let actual = ids;
    const expected = [...ids];
    for (const [source, target] of moves) {
      const from = source % ids.length;
      const to = target % ids.length;
      const next = reordered(actual, from, mutate ? from : to);
      const [moved] = expected.splice(from, 1);
      expected.splice(to, 0, moved);
      if (JSON.stringify(next) !== JSON.stringify(expected)) return false;
      if (from !== to && next === actual) return false;
      actual = next;
    }
    return true;
  });
}

test('question moves preserve stable IDs and match an independent list model', async () => {
  await fc.assert(compare(false), { seed: 3240, numRuns: propertyRuns });
});

test('reversing valid moves restores the baseline and out-of-range moves preserve identity', async () => {
  await fc.assert(fc.property(cases, ({ ids, moves }) => {
    const original = [...ids];
    const indices = moves.map(([source, target]) => [source % ids.length, target % ids.length] as const);
    let current = ids;

    for (const [from, to] of indices) {
      expect(reordered(current, -1 - from, to)).toBe(current);
      expect(reordered(current, from, ids.length + to)).toBe(current);
      current = reordered(current, from, to);
    }

    expect(ids).toEqual(original);
    for (const [from, to] of indices.reverse()) {
      current = reordered(current, to, from);
    }
    expect(current).toEqual(original);
  }), { seed: 3255, numRuns: propertyRuns });
});

async function captureFailure(path?: string) {
  let evidence: { path: string; shrinks: number; counterexample: unknown } | undefined;
  await expect(fc.assert(compare(true), {
    seed: 3240,
    path,
    numRuns: 80,
    plugins: [() => ({ onAllRunsComplete: result => {
      if (result.failed && result.counterexamplePath !== null) {
        evidence = {
          path: result.counterexamplePath,
          shrinks: result.numShrinks,
          counterexample: result.counterexample,
        };
      }
    } })],
  })).rejects.toThrow();
  if (!evidence) throw new Error('Missing generated counterexample');
  return evidence;
}

test('an incorrect no-op move shrinks and replays', async () => {
  const failure = await captureFailure();
  expect(failure.shrinks).toBeGreaterThan(0);
  const replay = await captureFailure(failure.path);
  expect(replay.counterexample).toEqual(failure.counterexample);

});
test('moves the second stable ID ahead of the first', () => {
  const ids = [0, 1];
  expect(reordered(ids, 1, 0)).toEqual([1, 0]);
  expect(ids).toEqual([0, 1]);
});
test('undoes the minimized last-to-first move', () => {
  const ids = [0, -1, 1];
  const moved = reordered(ids, 2, 0);
  expect(moved).toEqual([1, 0, -1]);
  expect(reordered(moved, 0, 2)).toEqual(ids);
});
