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
    -c tests/visual/forms-editor.config.ts --grep 'supports keyboard' --output "$work/$browser" --reporter json > "$work/$browser.json"
  node -e 'const {stats}=require(process.argv[1]); if(stats.expected!==2||stats.unexpected||stats.skipped||stats.flaky) process.exit(1); console.log(JSON.stringify(stats))' "$work/$browser.json"
  echo "$browser elapsed_seconds=$((SECONDS-started))"
done
