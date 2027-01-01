import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import test from 'node:test';

// Fixture v2. Each browser runs the same desktop and narrow viewports.
// This corpus covers the editor canvas, including an empty draft.
// Preview and branch editing require separate lifecycle fixtures.
const factors = {
  viewport: ['desktop', 'narrow'],
  locale: ['en', 'ja'],
  theme: ['light', 'dark'],
  draft: ['empty', 'populated'],
};

const rows = Object.entries(factors).reduce((partial, [factor, values]) =>
  partial.flatMap(row => values.map(value => ({ ...row, [factor]: value }))), [{}]);
const columns = Object.keys(factors);
const pairs = columns.flatMap((left, position) => columns.slice(position + 1).map(right => [left, right]));
const targeted = [...pairs, ['viewport', 'locale', 'theme']];
const triples = columns.map(omitted => columns.filter(column => column !== omitted));

// With four binary factors, every triple determines the omitted value
// uniquely when the number of second-level values must be even.
const globalThreeWay = rows.filter(row =>
  columns.filter(column => row[column] === factors[column][1]).length % 2 === 0);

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

test('editor matrix retains all valid pairs and the selected viewport-locale-theme triples', () => {
  const pairwise = selectRows(pairs);
  const expanded = selectRows(targeted);
  verifyCoverage(pairwise, pairs);
  verifyCoverage(expanded, targeted);
  assert.ok(pairwise.length < expanded.length);
  assert.equal(expanded.length, 8);
  assert.equal(rows.length, 16);
  const requiredTriples = expanded.map(row => JSON.stringify([row.viewport, row.locale, row.theme]));
  assert.equal(new Set(requiredTriples).size, 8);
  console.log(JSON.stringify({ fixtureVersion: 2, full: rows.length, pairwise: pairwise.length, expanded }));
});

test('removing any expanded row leaves an uncovered feasible triple', () => {
  const expanded = selectRows(targeted);
  for (const removed of expanded) {
    assert.throws(() => verifyCoverage(expanded.filter(row => row !== removed), targeted),
      /Missing editor interaction/);
  }
});

test('eight editor rows cover every feasible three-factor interaction', () => {
  assert.equal(globalThreeWay.length, 8);
  verifyCoverage(globalThreeWay, triples);
  for (const removed of globalThreeWay) {
    assert.throws(() => verifyCoverage(globalThreeWay.filter(row => row !== removed), triples),
      /Missing editor interaction/);
  }
});

const storybook = process.env.COGLATAS_FORMS_MATRIX_STORYBOOK;
const browserName = process.env.COGLATAS_FORMS_MATRIX_BROWSER ?? 'chromium';
test('executes the full and reduced editor matrices in ' + browserName, { skip: !storybook }, async () => {
  const { chromium, firefox, webkit, expect } = await import('@playwright/test');
  const engines = new Map(Object.entries({ chromium, firefox, webkit }));
  assert.ok(engines.has(browserName), 'Expected chromium, firefox, or webkit.');
  const root = resolve(storybook);
  const origin = 'http://storybook.fixture.test';
  const browser = await engines.get(browserName).launch();
  try {
    const selections = [
      ['full', rows],
      ['pairwise', selectRows(pairs)],
      ['targeted', selectRows(targeted)],
      ['global-three-way', globalThreeWay],
    ];
    for (const [selection, cases] of selections) {
      const started = performance.now();
      for (const row of cases) {
        const mobile = row.viewport === 'narrow';
        const context = await browser.newContext({
          viewport: mobile ? { width: 360, height: 800 } : { width: 1280, height: 900 },
          locale: row.locale === 'ja' ? 'ja-JP' : 'en-US',
          timezoneId: 'UTC', colorScheme: row.theme, reducedMotion: 'reduce',
        });
        try {
          await context.route('**/*', route => {
            const url = new URL(route.request().url());
            const file = resolve(root, '.' + decodeURIComponent(url.pathname));
            if (url.origin !== origin || !file.startsWith(root + sep)) return route.abort();
            if (!existsSync(file)) return route.fulfill({ status: 404 });
            const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json' };
            return route.fulfill({ path: file, contentType: types[extname(file)] });
          });
          const page = await context.newPage();
          const story = (row.draft === 'empty' ? 'empty' : 'ready') + (row.locale === 'ja' ? '-japanese' : '');
          await page.goto(`${origin}/iframe.html?id=features-forms-workspace-draft-editor--${story}&viewMode=story`);
          const editor = page.locator('app-aq-workspace-draft-editor > section');
          await expect(editor).toBeVisible();
          await expect(editor).toHaveAttribute('lang', row.locale);
          assert.equal(await page.evaluate(() => window.innerWidth), mobile ? 360 : 1280);
          assert.equal(await page.evaluate(theme => matchMedia(`(prefers-color-scheme: ${theme})`).matches, row.theme), true);
          await expect(editor.locator('app-aq-draft-question-card')).toHaveCount(row.draft === 'empty' ? 0 : 2);
          if (row.draft === 'empty') {
            const hint = row.locale === 'ja' ? '設問を追加して下書きを作成してください。' : 'Add a question to start the draft.';
            await expect(editor.getByText(hint, { exact: true })).toBeVisible();
          }
        } finally {
          await context.close();
        }
      }
      console.log(JSON.stringify({ browser: browserName, selection, rows: cases.length, elapsedMs: Math.round(performance.now() - started) }));
    }
  } finally {
    await browser.close();
  }
});
