#!/usr/bin/env bash
set -euo pipefail

work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
export COGLATAS_FORMS_VISUAL_SNAPSHOTS="$work/snapshots"
export COGLATAS_FORMS_VISUAL_STATIC_DIR=frontend/storybook-static

sha256sum tests/visual/forms-editor.spec.ts
for browser in chromium firefox webkit; do
  echo "Forms accessibility browser: $browser"
  started=$SECONDS
  COGLATAS_FORMS_ACCESSIBILITY_BROWSER="$browser" node node_modules/@playwright/test/cli.js test \
    -c tests/visual/forms-editor.config.ts --grep 'supports keyboard' --update-snapshots=none \
    --output "$work/$browser" --reporter json > "$work/$browser.json" || {
      echo "The $browser accessibility tests failed." >&2
      exit 1
    }
  node - "$work/$browser.json" <<'JS'
const { stats } = require(process.argv[2]);
if (stats.expected !== 3 || stats.unexpected || stats.skipped || stats.flaky) {
  console.error('Expected all three accessibility tests to pass on their first attempt.');
  process.exitCode = 1;
}
console.log(JSON.stringify(stats));
JS
  echo "$browser elapsed_seconds=$((SECONDS-started))"
done
