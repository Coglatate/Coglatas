import assert from 'node:assert/strict';
import test from 'node:test';
import { reconcileBackendShardDiscovery } from './reconcile-backend-shard-discovery.mjs';

function discovery(...names) {
  return ['テストの一覧:', ...names.map(name => `    ${name}`)].join('\r\n');
}

const full = discovery('Case A', 'Case A', 'Case B', 'Case C');

test('preserves duplicate display names and allows reordering within disjoint shards', () => {
  assert.deepEqual(reconcileBackendShardDiscovery(full, [discovery('Case C', 'Case B'), discovery('Case A', 'Case A')]), {
    total: 4, distinctNames: 3, shardCounts: [2, 2],
  });
});

test('rejects empty, incomplete, overlapping and altered shard discovery', () => {
  const first = discovery('Case A', 'Case A');
  for (const [shards, diagnostic] of [
    [[first, discovery()], /no names/],
    [[first, discovery('Case B')], /omit/],
    [[first, discovery('Case B', 'Case C', 'Case A')], /more than one shard/],
    [[first, discovery('Case X', 'Case C')], /unexpected name/],
    [[discovery('Case A'), discovery('Case B', 'Case C')], /occurrence count/],
  ]) {
    assert.throws(() => reconcileBackendShardDiscovery(full, shards), diagnostic);
  }
});
