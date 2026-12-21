import assert from 'node:assert/strict';
import test from 'node:test';

// Fixture v1. The browser and emulated viewport are coupled by the existing
// Playwright projects. This corpus covers the editor canvas, including an empty
// draft. Preview and branch editing require separate lifecycle fixtures.
const factors = {
  profile: ['chromium-desktop', 'chromium-mobile'],
  locale: ['en', 'ja'],
  theme: ['light', 'dark'],
  draft: ['empty', 'populated'],
};

const rows = Object.entries(factors).reduce((partial, [factor, values]) =>
  partial.flatMap(row => values.map(value => ({ ...row, [factor]: value }))), [{}]);
const columns = Object.keys(factors);
const pairs = columns.flatMap((left, position) => columns.slice(position + 1).map(right => [left, right]));
const targeted = [...pairs, ['profile', 'locale', 'theme']];

function interactions(row, groups) {
  return groups.map(group => JSON.stringify(group.map(key => [key, row[key]])));
}

function selectRows(groups) {
  const pending = new Set(rows.flatMap(row => interactions(row, groups)));
  const candidates = rows.map(row => ({ row, coverage: interactions(row, groups) }));
  const selected = [];
  while (pending.size) {
    const ordered = candidates.map(candidate => ({
      ...candidate,
      score: candidate.coverage.filter(key => pending.has(key)).length,
    })).sort((left, right) => right.score - left.score);
    const best = ordered[0];
    assert.ok(best.score > 0, 'At least one valid candidate must cover a remaining interaction');
    selected.push(best.row);
    for (const interaction of best.coverage) pending.delete(interaction);
  }
  return selected;
}

function verifyCoverage(selected, groups) {
  // Independently check each feasible projection directly against the selected rows.
  for (const group of groups) {
    for (const candidate of rows) {
      assert.ok(selected.some(row => group.every(key => row[key] === candidate[key])),
        'Missing editor interaction: ' + group.map(key => key + '=' + candidate[key]).join(', '));
    }
  }
}

test('editor matrix retains all valid pairs and the selected profile-locale-theme triples', () => {
  const pairwise = selectRows(pairs);
  const expanded = selectRows(targeted);
  verifyCoverage(pairwise, pairs);
  verifyCoverage(expanded, targeted);
  assert.ok(pairwise.length < expanded.length);
  assert.equal(expanded.length, 8);
  assert.equal(rows.length, 16);
  const requiredTriples = expanded.map(row => JSON.stringify([row.profile, row.locale, row.theme]));
  assert.equal(new Set(requiredTriples).size, 8);
  console.log(JSON.stringify({ fixtureVersion: 1, full: rows.length, pairwise: pairwise.length, expanded }));
});

test('removing any expanded row leaves an uncovered feasible triple', () => {
  const expanded = selectRows(targeted);
  for (const removed of expanded) {
    assert.throws(() => verifyCoverage(expanded.filter(row => row !== removed), targeted),
      /Missing editor interaction/);
  }
});
