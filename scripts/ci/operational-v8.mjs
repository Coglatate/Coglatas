import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { SourceMap } from 'node:module';
import { relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const digest = text => createHash('sha256').update(text).digest('hex');
const compare = (left, right) => left < right ? -1 : left > right ? 1 : 0;

function pointAt(offset, lines) {
  assert.ok(Number.isSafeInteger(offset) && offset >= 0 && offset <= lines.at(-1).end);
  let line = lines.findIndex(({ end }) => offset < end);
  if (line < 0) line = lines.length - 1;
  return [line, offset - lines[line].start];
}

function sourcePath(root, address) {
  const path = relative(root, fileURLToPath(address)).split(sep).join('/');
  assert.ok(path && path !== '..' && !path.startsWith('../'), 'Coverage source lies outside the checkout');
  return path;
}

function describeSource(root, source, sourceMap) {
  const text = readFileSync(resolve(root, source), 'utf8');
  const lines = [];
  for (const part of text.split(/(?<=\n)/)) {
    const start = lines.at(-1)?.end ?? 0;
    lines.push({ start, end: start + part.length });
  }
  if (text.endsWith('\n')) lines.push({ start: text.length, end: text.length });
  const identity = digest(text.replaceAll('\r\n', '\n'));
  let map = null;
  let mapIdentity = null;
  if (sourceMap) {
    const data = sourceMap.data;
    assert.equal(data?.version, 3, 'Unreadable V8 source map');
    const sources = data.sources.map(address => sourcePath(root, address));
    const hashes = sources.map((file, index) => digest(
      (data.sourcesContent?.[index] ?? readFileSync(resolve(root, file), 'utf8')).replaceAll('\r\n', '\n')));
    mapIdentity = digest(JSON.stringify([sources, hashes, data.names, data.mappings]));
    map = new SourceMap(data);
  }
  return {
    identity, mapIdentity,
    point(offset) {
      const generated = pointAt(offset, lines);
      const original = map?.findEntry(...generated);
      return original?.originalSource === undefined ? [generated] :
        [generated, sourcePath(root, original.originalSource), original.originalLine, original.originalColumn];
    }
  };
}

// Retain V8's full parent function and child range identities. No per-line
// multisets or ordinal IDs are used to match multiple ranges on one line.
export function normalizeV8(root, sources, snapshots) {
  const records = new Map(sources.map(source => [source, { functions: new Map() }]));
  for (const snapshot of snapshots) {
    assert.ok(Array.isArray(snapshot.result), 'Missing V8 script results');
    for (const script of snapshot.result) {
      if (!script.url.startsWith('file:')) continue;
      const path = relative(root, fileURLToPath(script.url)).split(sep).join('/');
      const source = records.get(path);
      if (!source) continue;
      const map = snapshot['source-map-cache']?.[script.url];
      const description = describeSource(root, path, map);
      if (source.description) {
        assert.equal(description.mapIdentity, source.description.mapIdentity, `Inconsistent source maps for ${path}`);
      }
      source.description = description;
      const seen = new Set();
      for (const [index, fn] of script.functions.entries()) {
        assert.ok(fn.ranges.length > 0, `Missing function range in ${path}`);
        const [whole] = fn.ranges;
        for (const range of fn.ranges) {
          assert.ok(Number.isSafeInteger(range.count) && range.count >= 0 &&
            range.startOffset >= whole.startOffset && range.endOffset <= whole.endOffset &&
            range.endOffset > range.startOffset, `Invalid coverage range in ${path}`);
        }
        const name = fn.functionName;
        const key = JSON.stringify([index === 0 ? 'script' : 'function', name,
          description.point(whole.startOffset), description.point(whole.endOffset)]);
        assert.ok(!seen.has(key), `Ambiguous function range in ${path}: ${key}`);
        seen.add(key);
        const entry = source.functions.get(key) ?? { covered: false, blocks: new Map(), observations: [] };
        entry.covered ||= whole.count > 0;
        if (fn.isBlockCoverage) {
          entry.observations.push(fn.ranges);
          for (const block of fn.ranges.slice(1)) {
            entry.blocks.set(JSON.stringify([description.point(block.startOffset),
              description.point(block.endOffset)]), block);
          }
        }
        source.functions.set(key, entry);
      }
    }
  }
  return Object.fromEntries([...records].sort(([left], [right]) => compare(left, right)).map(([path, source]) => {
    assert.ok(source.description && source.functions.size, `Missing scoped V8 coverage for ${path}`);
    const functions = [...source.functions].sort(([left], [right]) => compare(left, right)).map(([key, entry]) => {
      const blocks = [...entry.blocks].sort(([left], [right]) => compare(left, right)).map(([block, bounds]) => {
        // V8 omits ranges whose counts match their parent. Recover inherited
        // hits from the smallest covering range in each block-level snapshot.
        const covered = entry.observations.some(ranges => {
          const covering = ranges.filter(range => range.startOffset <= bounds.startOffset &&
            range.endOffset >= bounds.endOffset);
          return covering.at(-1).count > 0;
        });
        return [JSON.parse(block), covered];
      });
      return { identity: JSON.parse(key), covered: entry.covered, blocks };
    });
    return [path, { source: source.description.identity, sourceMap: source.description.mapIdentity, functions }];
  }));
}
