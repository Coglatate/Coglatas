import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { sanitizeSyncfusionThemeCss, stripExternalGoogleFontImports } from './sanitize-syncfusion-theme-css.mjs';

test('removes unquoted Google Fonts imports without changing local theme rules', () => {
  const source = [
    '@import url(https://fonts.googleapis.com/css2?family=Roboto:wght@400;500&display=swap);',
    '@import "./local-overrides.css";',
    '.e-control { font-family: Roboto, sans-serif; }'
  ].join('\n');

  const sanitized = stripExternalGoogleFontImports(source);

  assert.equal(
    sanitized,
    ['', '@import "./local-overrides.css";', '.e-control { font-family: Roboto, sans-serif; }'].join('\n')
  );
});

test('removes every quoted Google Fonts import in a minified theme', () => {
  const source = '@import url("https://fonts.googleapis.com/css?family=Roboto:300,400");@import \'https://fonts.googleapis.com/icon?family=Material+Icons\';.e-grid{display:block}';

  const sanitized = stripExternalGoogleFontImports(source);

  assert.equal(sanitized, '.e-grid{display:block}');
});

void test('preserves the original filesystem failure when the theme directory cannot be inspected', async () => {
  const root = await mkdtemp(join(tmpdir(), 'theme-sanitizer-'));
  try {
    await assert.rejects(sanitizeSyncfusionThemeCss(join(root, 'missing')), error => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /^Unable to inspect Syncfusion theme directory /u);
      assert.equal(error.cause?.code, 'ENOENT');
      return true;
    });
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});
