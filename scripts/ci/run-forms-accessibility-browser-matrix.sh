set -euo pipefail
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
export COGLATAS_FORMS_VISUAL_SNAPSHOTS="$work/snapshots"
export COGLATAS_FORMS_VISUAL_STATIC_DIR=frontend/storybook-static
sha256sum tests/visual/forms-editor.spec.ts
for browser in chromium firefox webkit; do
  echo "Forms accessibility browser: $browser"
  COGLATAS_FORMS_ACCESSIBILITY_BROWSER="$browser"     /usr/bin/time -f "$browser elapsed=%e peak_kib=%M"     node node_modules/@playwright/test/cli.js test -c tests/visual/forms-editor.config.ts       --grep 'supports keyboard' --output "$work/$browser" --reporter line
done
