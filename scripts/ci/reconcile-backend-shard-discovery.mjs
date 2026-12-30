import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

function discoveryCounts(output) {
  const counts = new Map();
  for (const line of output.split(/\r?\n/u)) {
    if (!/^ {4}\S/u.test(line)) continue;
    const name = line.trimEnd().slice(4);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  if (counts.size === 0) throw new Error('Test discovery returned no names.');
  return counts;
}

// VSTest can emit duplicate display names. Preserve occurrence counts, and
// require every occurrence of a name to belong to one shard.
export function reconcileBackendShardDiscovery(fullOutput, shardOutputs) {
  if (shardOutputs.length < 2) throw new Error('At least two shard captures are required.');
  const expected = discoveryCounts(fullOutput);
  const selected = new Set();
  const shardCounts = shardOutputs.map(output => {
    let count = 0;
    for (const [name, occurrences] of discoveryCounts(output)) {
      if (selected.has(name)) throw new Error('A test display name appears in more than one shard.');
      if (expected.get(name) !== occurrences) throw new Error('A shard contains an unexpected name or occurrence count.');
      selected.add(name);
      count += occurrences;
    }
    return count;
  });
  if (selected.size !== expected.size) throw new Error('The shard captures omit discovered test names.');
  return { total: shardCounts.reduce((total, count) => total + count, 0), distinctNames: expected.size, shardCounts };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [fullOutput, ...shardOutputs] = process.argv.slice(2).map(path => readFileSync(path, 'utf8'));
  console.log(JSON.stringify(reconcileBackendShardDiscovery(fullOutput, shardOutputs)));
}
