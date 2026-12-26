import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'postcss';

const frontend = fileURLToPath(new URL('../', import.meta.url));
const vendor = join(frontend, 'node_modules/dhtmlx-gantt/codebase/dhtmlxgantt.css');
const output = join(frontend, '.angular/dhtmlx-gantt/dhtmlx-chart.css');
const noticeName = 'dhtmlx-gantt.MIT.txt';
const notice = join(frontend, 'src/third-party', noticeName);
const vendorSha256 = 'a65e43bb5bf06c6543ffffa9788ee58056c2b87997fd19e3fa9ff12a5b92b800';
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const source = readFileSync(vendor);
assert.equal(sha256(source), vendorSha256, 'Qualify DHTMLX CSS before changing the pinned distribution.');
assert.equal(sha256(readFileSync(notice)), '2227d175570548d6b0ea3c286878dd11225b0eaec6f6eb5e125f6b0465fdb717');
const stylesheet = parse(source.toString('utf8'), { from: vendor });

const removedFaces = { Inter: 0, 'dhx-gantt-icons': 0 };
stylesheet.walkAtRules('font-face', (face) => {
  const family = face.nodes.find((node) => node.prop === 'font-family')?.value;
  assert.ok(Object.hasOwn(removedFaces, family), 'Unexpected DHTMLX font family.');
  removedFaces[family]++;
  face.remove();
});
assert.deepEqual(removedFaces, { Inter: 6, 'dhx-gantt-icons': 1 });

const unusedImages = new Set(['.gantt_window_content_resizer', '.gantt_empty_state_image']);
let removedIconRules = 0;
let removedGlyphs = 0;
let localFontTokens = 0;
stylesheet.walkRules((rule) => {
  const iconFont = rule.nodes.some((node) => node.prop === 'font-family' && node.value === 'dhx-gantt-icons');
  const privateGlyph = rule.nodes.some((node) => node.prop === 'content' && /[\uE000-\uF8FF]/u.test(node.value));
  if (iconFont || privateGlyph) {
    removedIconRules += Number(iconFont);
    removedGlyphs += Number(privateGlyph);
    rule.remove();
  }
});
stylesheet.walkDecls((declaration) => {
  if (declaration.prop === '--dhx-gantt-font-family') {
    declaration.value = 'var(--coglatas-font-family, system-ui, sans-serif)';
    localFontTokens++;
  }
  if (declaration.prop === 'background-image' && unusedImages.has(declaration.parent.selector) &&
      declaration.value.startsWith('url(data:image/png;base64,')) {
    unusedImages.delete(declaration.parent.selector);
    declaration.remove();
  }
});
assert.equal(unusedImages.size, 0);
assert.equal(removedIconRules, 8);
assert.equal(removedGlyphs, 59);
assert.equal(localFontTokens, 5);

const css = stylesheet.toString();
// The lazy chart stylesheet must be complete without any resource lookup.
assert.doesNotMatch(css, /@import\b|@font-face\b|url\s*\(|[\uE000-\uF8FF]|dhx-gantt-icons/iu);
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, css);
copyFileSync(notice, join(dirname(output), noticeName));
console.log(JSON.stringify({
  vendorSha256, stylesheetSha256: sha256(css), removedFaces, removedImages: 2,
  removedIconRules, removedGlyphs, localFontTokens
}));
