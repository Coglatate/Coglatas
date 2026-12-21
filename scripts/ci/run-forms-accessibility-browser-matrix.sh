set -euo pipefail
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
export COGLATAS_FORMS_VISUAL_SNAPSHOTS="$work/snapshots"
export COGLATAS_FORMS_VISUAL_STATIC_DIR=frontend/storybook-static
sha256sum tests/visual/forms-editor.spec.ts
for browser in chromium firefox webkit; do
  echo "Forms accessibility browser: $browser"
done
