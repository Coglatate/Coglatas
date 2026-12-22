#!/usr/bin/env bash
set -Eeuo pipefail

work="$(mktemp -d)"
export COGLATAS_FORMS_VISUAL_SNAPSHOTS="$work/snapshots"
export COGLATAS_FORMS_VISUAL_STATIC_DIR=frontend/storybook-static
unset COGLATAS_FORMS_VISUAL_NEGATIVE
trap 'rm -rf -- "$work"' EXIT
test -s "$COGLATAS_FORMS_VISUAL_STATIC_DIR/iframe.html"

visual=(node node_modules/@playwright/test/cli.js test -c tests/visual/forms-editor.config.ts)
"${visual[@]}" --update-snapshots=all --output "$work/capture"
for theme in light dark; do
  for width in 1280 360; do
    test -s "$COGLATAS_FORMS_VISUAL_SNAPSHOTS/forms-editor-$theme-$width.png"
  done
done
(
  cd "$COGLATAS_FORMS_VISUAL_SNAPSHOTS"
  references=(forms-editor-light-1280.png forms-editor-light-360.png
    forms-editor-dark-1280.png forms-editor-dark-360.png)
  wc -c "${references[@]}"
  sha256sum "${references[@]}"
)
"${visual[@]}" --update-snapshots=none --output "$work/replay"

negative_status=0
COGLATAS_FORMS_VISUAL_NEGATIVE=1 "${visual[@]}" --update-snapshots=none \
  --grep 'Forms draft editor in light at 1280px$' --output "$work/negative" || negative_status=$?
if [[ "$negative_status" != 1 ]] ||
   [[ -z "$(find "$work/negative" -name 'forms-editor-light-1280-diff.png' -type f -size +0c -print -quit)" ]]; then
  echo "The deliberate opacity change did not produce the expected screenshot diff." >&2
  exit 1
fi
echo "The Linux replay matched all four temporary references and detected the deliberate screenshot change."
