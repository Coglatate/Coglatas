#!/usr/bin/env bash
set -Eeuo pipefail

if [[ "${COGLATAS_FRONTEND_EXECUTION_EVIDENCE:-0}" != "0" || "${CI:-false}" != "true" ]]; then
  echo "Run the worker trial in the Linux CI-parity container with gate evidence disabled." >&2
  exit 2
fi

reports="$(mktemp -d)"
trap 'rm -rf -- "$reports"' EXIT
observations=(artifacts/group-keyboard-observation artifacts/search-drawer-observation)
for directory in "${observations[@]}"; do
  if [[ -e "$directory" || -L "$directory" ]]; then
    echo "The worker trial requires a fresh checkout without existing browser observations." >&2
    exit 2
  fi
done
bash scripts/ci/npm-ci-retry.sh .
bash scripts/ci/npm-ci-retry.sh frontend
npm --prefix frontend run build
test -f frontend/dist/coglatas-web/index.html
export PLAYWRIGHT_SKIP_BUILD=1

control_status=0
trial_status=0
PLAYWRIGHT_JSON_OUTPUT_FILE="$reports/one.json" npm run test:ui:angular -- --reporter=json \
  --workers=1 --output "$reports/one-output" || control_status=$?
mkdir "$reports/one-observations"
for directory in "${observations[@]}"; do
  if [[ -d "$directory" ]]; then
    mv -- "$directory" "$reports/one-observations/"
  fi
done
PLAYWRIGHT_JSON_OUTPUT_FILE="$reports/two.json" npm run test:ui:angular -- --reporter=json \
  --workers=2 --output "$reports/two-output" || trial_status=$?
printf 'One-worker exit: %d\nTwo-worker exit: %d\n' "$control_status" "$trial_status"
if (( control_status != 0 || trial_status != 0 )); then
  exit 1
fi
node scripts/ci/compare-playwright-worker-runs.mjs "$reports/one.json" "$reports/two.json"
