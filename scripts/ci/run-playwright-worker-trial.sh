#!/usr/bin/env bash
set -Eeuo pipefail

if [[ "${COGLATAS_FRONTEND_EXECUTION_EVIDENCE:-0}" != "0" || "${CI:-false}" != "true" ]]; then
  echo "Run the worker trial in the Linux CI-parity container with gate evidence disabled." >&2
  exit 2
fi

reports="$(mktemp -d)"
trap 'rm -f -- "$reports/one.json" "$reports/two.json"; rmdir -- "$reports"' EXIT
bash scripts/ci/npm-ci-retry.sh .
bash scripts/ci/npm-ci-retry.sh frontend
npm --prefix frontend run build
test -f frontend/dist/coglatas-web/index.html
export PLAYWRIGHT_SKIP_BUILD=1

control_status=0
trial_status=0
PLAYWRIGHT_JSON_OUTPUT_FILE="$reports/one.json" npm run test:ui:angular -- --reporter=json --workers=1 || control_status=$?
PLAYWRIGHT_JSON_OUTPUT_FILE="$reports/two.json" npm run test:ui:angular -- --reporter=json --workers=2 || trial_status=$?
printf 'One-worker exit: %d\nTwo-worker exit: %d\n' "$control_status" "$trial_status"
if (( control_status != 0 || trial_status != 0 )); then
  exit 1
fi
node scripts/ci/compare-playwright-worker-runs.mjs "$reports/one.json" "$reports/two.json"
