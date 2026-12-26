import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { classifyLicense, collectInventory, summarizeStylesheet } from './inventory-web-ui-licenses.mjs';

test('reports package metadata without treating vendor or expression metadata as admission', () => {
  assert.equal(classifyLicense('ag-grid-community', 'MIT'), 'permissive-metadata');
  assert.equal(classifyLicense('dhtmlx-gantt', 'MIT'), 'permissive-metadata');
  assert.equal(classifyLicense('ag-grid-enterprise', 'MIT'), 'prohibited-commercial-edition');
  assert.equal(classifyLicense('@ag-grid-enterprise/example', null), 'prohibited-commercial-edition');
  assert.equal(classifyLicense('@syncfusion/example', 'SEE LICENSE IN license'), 'conditional-vendor');
  assert.equal(classifyLicense('example', 'MPL-2.0'), 'prohibited-license');
  assert.equal(classifyLicense('example', 'MIT OR GPL-3.0-only'), 'review-required');
  assert.equal(classifyLicense('example', null), 'unknown');
});

test('records inline font bytes and external host without copying a payload or URL parameters', () => {
  const result = summarizeStylesheet(
    '@font-face { font-family: "Example"; src: url("data:font/woff2;base64,YWJj"); }' +
    '.test { background: url(https://example.invalid/image.png?marker=testing); }',
  );

  assert.deepEqual(result, {
    fontFaces: ['Example'],
    externalHosts: ['example.invalid'],
    embeddedAssets: [{
      mediaType: 'font/woff2',
      bytes: 3,
      sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    }],
  });
});

test('refuses to associate a build artifact with a different source revision', (context) => {
  const root = mkdtempSync(join(tmpdir(), 'web-ui-inventory-'));
  const artifacts = join(root, 'artifacts');
  const ci = join(artifacts, 'ci');
  const marker = join(ci, 'frontend-build-sha');
  mkdirSync(ci, { recursive: true });
  writeFileSync(marker, 'unrelated');
  context.after(() => {
    unlinkSync(marker);
    rmdirSync(ci);
    rmdirSync(artifacts);
    rmdirSync(root);
  });

  assert.throws(() => collectInventory('HEAD', root), /Frontend build SHA does not match/u);
});
