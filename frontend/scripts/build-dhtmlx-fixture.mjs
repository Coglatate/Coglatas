import './prepare-dhtmlx-fixture-css.mjs';

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const frontend = fileURLToPath(new URL('../', import.meta.url));
const output = 'dist/dhtmlx-adoption-fixture';
const licenseName = 'dhtmlx-gantt.MIT.txt';
const license = join(frontend, 'src/third-party', licenseName);
const noticeSha256 = createHash('sha256').update(readFileSync(license)).digest('hex');
assert.equal(noticeSha256, '2227d175570548d6b0ea3c286878dd11225b0eaec6f6eb5e125f6b0465fdb717');

execFileSync(process.execPath, ['node_modules/@angular/cli/bin/ng.js', 'build', '--configuration',
  'production,dhtmlx-adoption-fixture', '--stats-json'], { cwd: frontend, stdio: 'inherit' });
execFileSync(process.execPath, ['scripts/sanitize-syncfusion-theme-css.mjs', output], { cwd: frontend, stdio: 'inherit' });

const licenses = join(frontend, output, 'licenses');
mkdirSync(licenses, { recursive: true });
copyFileSync(license, join(licenses, licenseName));
