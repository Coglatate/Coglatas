#!/usr/bin/env bash
set -Eeuo pipefail

work="$(mktemp -d)"
export COGLATAS_FORMS_VISUAL_SNAPSHOTS="$work/snapshots"
export PLAYWRIGHT_STATIC_ROOT=frontend/storybook-static
unset COGLATAS_FORMS_VISUAL_NEGATIVE

node tests/ui/serve-static.mjs --port 4178 >"$work/server.log" 2>&1 &
server_pid=$!
cleanup() {
  kill "$server_pid" 2>/dev/null || true
  wait "$server_pid" 2>/dev/null || true
  rm -rf -- "$work"
}
trap cleanup EXIT
node --input-type=module -e '
  import { setTimeout } from "node:timers/promises";
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      if ((await fetch("http://127.0.0.1:4178/iframe.html")).ok) process.exit(0);
    } catch {}
    await setTimeout(250);
  }
  throw new Error("The synthetic Storybook server did not become ready.");
'

visual=(node node_modules/@playwright/test/cli.js test -c tests/visual/forms-editor.config.ts)
"${visual[@]}" --update-snapshots=all --output "$work/capture"
for theme in light dark; do
  for width in 1280 360; do
    test -s "$COGLATAS_FORMS_VISUAL_SNAPSHOTS/forms-editor-$theme-$width.png"
  done
done
wc -c "$COGLATAS_FORMS_VISUAL_SNAPSHOTS"/*.png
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
