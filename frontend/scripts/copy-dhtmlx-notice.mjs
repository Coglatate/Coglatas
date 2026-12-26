import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const frontend = fileURLToPath(new URL('../', import.meta.url));
const name = 'dhtmlx-gantt.MIT.txt';
const source = join(frontend, '.angular/dhtmlx-gantt', name);
const target = join(frontend, 'dist/coglatas-web/licenses', name);
const sha256 = createHash('sha256').update(readFileSync(source)).digest('hex');
assert.equal(sha256, '2227d175570548d6b0ea3c286878dd11225b0eaec6f6eb5e125f6b0465fdb717');
mkdirSync(dirname(target), { recursive: true });
copyFileSync(source, target);
