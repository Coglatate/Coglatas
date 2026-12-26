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
assert.equal(sha256, 'acdb45fbc7d5335697a2d328bdab0b6285ea398e1532720a5b7be897ec70628f');
mkdirSync(dirname(target), { recursive: true });
copyFileSync(source, target);
