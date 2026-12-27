#!/usr/bin/env bash
set -euo pipefail
umask 077

[[ "$#" = 1 && "${GITHUB_ACTIONS:-}" = true && "${RUNNER_ENVIRONMENT:-}" = github-hosted &&
   "${RUNNER_OS:-}" = macOS && "${RUNNER_ARCH:-}" = ARM64 && "$(uname -s)" = Darwin && "$EUID" != 0 ]]
scratch=$1
[[ "$scratch" = "$(cd "$RUNNER_TEMP" && pwd -P)/cocoa-u22" && ! -L "$scratch" && -O "$scratch" &&
   "$(cd "$scratch" && pwd -P)" = "$scratch" ]]
lane=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
product="$scratch/product"
manifest="$scratch/verified-product.json"
entry="$lane/cocoa-u22-stage/run.mjs"
receipts="$scratch/paired-receipts"
mkdir -m 700 "$receipts"

verify_inventory() {
  local part=$1 expected=$2
  local output="$receipts/$part-count"
  find "$scratch/$part" -type f -print | wc -l | tr -d ' ' > "$output"
  [[ "$(cat "$output")" = "$expected" ]]
  ( cd "$scratch/$part" && /usr/bin/shasum -a 256 -c "$scratch/$part.sha256" >/dev/null )
}

run_arm() {
  local arm=$1 cache=$2 result=0 receipt status
  shift 2
  mkdir -m 700 "$receipts/$arm"
  PLAYWRIGHT_BROWSERS_PATH="$cache" bash "$lane/run-cocoa-u22-postgres.sh" \
    "$product" "$scratch" "$manifest" "$entry" "$@" || result=$?
  receipt="$scratch/receipt.json"
  cp "$receipt" "$receipts/$arm/lifecycle.json"
  local relative
  for relative in staging-sanitized.json browser-sanitized.json; do
    if [[ -f "$scratch/restricted/playwright/cocoa-u22/$relative" ]]; then
      cp "$scratch/restricted/playwright/cocoa-u22/$relative" "$receipts/$arm/$relative"
    fi
  done
  status=$(node --input-type=module - "$receipt" "$arm" "$result" <<'NODE'
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const [file, arm, result] = process.argv.slice(2);
const value = JSON.parse(readFileSync(file, 'utf8'));
assert.equal(value.source, 'ca0fdc2ef1d940e959cd22d1be412c6c6994d586');
assert.equal(value.tree, 'd021e4cb55254704e53389ae0b99738eb4c56a7d');
assert.equal(value.engineArm, arm);
assert.equal(value.runnerAttempts, 1);
assert.equal(value.fixtureVerified, true);
assert.equal(value.unauthenticatedArchiveProbeStatus, 401);
assert.deepEqual(value.cleanup, { hostStopped: true, databaseDropped: true, clusterStopped: true, failed: false });
assert.equal(value.status, result === '0' ? 'passed' : 'failed');
console.log(value.status);
NODE
  )
  verify_inventory frontend 115
  verify_inventory backend 52
  printf '%s\n' "$status" > "$receipts/$arm/outcome"
}

# The second disposable lifecycle can start only after the first one produced
# a verified teardown receipt and its independent product rehash completed.
run_arm repository-pinned "$scratch/browsers"
mv "$scratch/restricted" "$scratch/pinned-restricted"
mv "$scratch/receipt.json" "$scratch/pinned-lifecycle.json"

helper="$lane/cocoa-u22-stage/prospective-r2413.mjs"
export PLAYWRIGHT_BROWSERS_PATH="$scratch/prospective-browsers"
node "$helper" prepare "$product"
npm --prefix "$scratch/prospective-tooling" ci --ignore-scripts --no-audit --no-fund --registry=https://registry.npmjs.org/
node "$scratch/prospective-tooling/node_modules/@playwright/test/cli.js" install webkit
node "$helper" activate "$product"
run_arm prospective-r2413 "$PLAYWRIGHT_BROWSERS_PATH" --prospective-r2413

printf '{"source":"ca0fdc2ef1d940e959cd22d1be412c6c6994d586","tree":"d021e4cb55254704e53389ae0b99738eb4c56a7d","sameHostAndProductInventory":true,"armOrder":["repository-pinned","prospective-r2413"],"pinnedStatus":"%s","prospectiveStatus":"%s"}\n' \
  "$(cat "$receipts/repository-pinned/outcome")" "$(cat "$receipts/prospective-r2413/outcome")" > "$receipts/comparison.json"
[[ "$(cat "$receipts/repository-pinned/outcome")" = passed && "$(cat "$receipts/prospective-r2413/outcome")" = passed ]]
