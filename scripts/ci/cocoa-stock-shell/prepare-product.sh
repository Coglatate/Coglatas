#!/usr/bin/env bash
set -euo pipefail
umask 077

script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
source "$script_dir/qualification-pin.sh"
if [[ "$attribution_source_approved" != true || "$source_scope" != 'integration-task-history-9bee4ed' ]]; then
  echo 'An approved exact stock Shell Task-history source pin is required.' >&2
  exit 2
fi
[[ "$source_sha" =~ ^[0-9a-f]{40}$ && "$tree_sha" =~ ^[0-9a-f]{40}$ ]]
scratch_root=$(cd "${RUNNER_TEMP:?}" && pwd -P)
[[ "$#" == 1 && "$1" == "$scratch_root/cocoa-stock-shell" && ! -e "$1" && ! -L "$1" ]]
scratch=$1
mkdir -m 700 -- "$scratch"
runner_checkout=$(pwd -P)
product="$scratch/product"
stage=host-admission
finish() {
  local result=$?
  set +e
  trap - EXIT
  if [[ "$result" != 0 ]]; then
    printf '{"stage":"%s","exitCode":%d,"sourceScope":"%s","requestedSource":"%s","requestedTree":"%s"}\n' \
      "$stage" "$result" "$source_scope" "$source_sha" "$tree_sha" > "$scratch/build-sanitized.json"
  fi
  exit "$result"
}
trap finish EXIT
[[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted &&
   "${RUNNER_OS:-}" == macOS && "${RUNNER_ARCH:-}" == ARM64 ]]
[[ "$(uname -s)" == Darwin && "$(uname -m)" == arm64 && "$(sw_vers -productVersion)" =~ ^26([.]|$) ]]
[[ "$(node -p process.arch)" == arm64 && "$(node --version)" == v26.15.1 ]]
[[ "$(git rev-parse HEAD)" == "${EXPECTED_HEAD:?}" && -z "$(git status --porcelain)" ]]

stage=product-source
if ! git cat-file -e "$source_sha^{commit}" 2>/dev/null; then
  GIT_TERMINAL_PROMPT=0 git -c credential.helper= fetch --no-tags --depth=1 --no-recurse-submodules \
    https://github.com/Coglatate/Coglatas.git "$source_sha"
  [[ "$(git rev-parse FETCH_HEAD)" == "$source_sha" ]] || exit 1
fi
[[ "$(git rev-parse "$source_sha^{commit}")" == "$source_sha" ]]
[[ "$(git rev-parse "$source_sha^{tree}")" == "$tree_sha" ]]
git worktree add --detach "$product" "$source_sha"
cd "$product"
[[ "$(git rev-parse HEAD)" == "$source_sha" && "$(git rev-parse 'HEAD^{tree}')" == "$tree_sha" ]]

stage=frontend-install
[[ "$(git rev-parse HEAD:package-lock.json)" == a93b117d3e3995f3446d6937ff0d0f7c66d616f2 ]]
[[ "$(git rev-parse HEAD:frontend/package-lock.json)" == 850bda6a9dcc7584db1096c8561741cc4796b645 ]]
[[ "$(git rev-parse HEAD:global.json)" == d29fad2f2ecdb67c8811fa1af889424b15456a1f ]]
npm install --global npm@11.17.0 --ignore-scripts --no-audit --no-fund
[[ "$(npm --version)" == 11.17.0 ]]
bash scripts/ci/npm-ci-retry.sh .
bash scripts/ci/npm-ci-retry.sh frontend

stage=frontend-build
NG_BUILD_MAX_WORKERS=2 npm --prefix frontend run build
npm --prefix frontend run analyze:bundle
mv -- frontend/dist/coglatas-web "$scratch/frontend"

stage=backend-build
[[ "$(dotnet --version)" == "$(node -p 'require("./global.json").sdk.version')" ]]
dotnet tool restore
dotnet restore src/Coglatas.Web/Coglatas.Web.csproj --disable-parallel
dotnet publish src/Coglatas.Web/Coglatas.Web.csproj --configuration Release --no-restore \
  --disable-build-servers -m:1 -p:BuildAngularFrontendOnPublish=false --output "$scratch/backend"
printf '%s\n' "$source_sha" > "$scratch/backend/source-sha"

stage=browser-install
export PLAYWRIGHT_BROWSERS_PATH="$scratch/browsers"
node node_modules/@playwright/test/cli.js install webkit
[[ "$(git rev-parse HEAD)" == "$source_sha" && -z "$(git status --porcelain --untracked-files=no)" ]]

stage=product-inventory
node --input-type=module - "$scratch" "$source_sha" "$tree_sha" "$source_scope" <<'NODE'
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [scratch, source, tree, sourceScope] = process.argv.slice(2);
const sha = path => createHash('sha256').update(readFileSync(path)).digest('hex');
function inventory(name) {
  const root = join(scratch, name);
  assert(lstatSync(root).isDirectory() && !lstatSync(root).isSymbolicLink());
  function files(relative = '') {
    return readdirSync(join(root, relative), { withFileTypes: true }).flatMap(entry => {
      assert(/^[A-Za-z0-9_+.-]+$/u.test(entry.name));
      assert(entry.isDirectory() || entry.isFile());
      const path = relative ? `${relative}/${entry.name}` : entry.name;
      return entry.isDirectory() ? files(path) : [path];
    });
  }
  const names = files().sort();
  assert(names.length > 0);
  const path = join(scratch, `${name}.sha256`);
  writeFileSync(path, `${names.map(name => `${sha(join(root, name))}  ${name}`).join('\n')}\n`, { flag: 'wx' });
  return { root, path, hash: sha(path), count: names.length };
}
const frontend = inventory('frontend');
const backend = inventory('backend');
assert.equal(frontend.count, 115);
assert.equal(backend.count, 52);
const manifest = {
  source, tree, sourceScope, product: join(scratch, 'product'), frontend: frontend.root, backend: backend.root,
  frontendInventory: frontend.path, backendInventory: backend.path,
  frontendIndexSha256: sha(join(frontend.root, 'index.html')),
  frontendInventorySha256: frontend.hash, backendInventorySha256: backend.hash,
  backendAssemblySha256: sha(join(backend.root, 'Coglatas.Web.dll')),
  migrationAssemblySha256: sha(join(backend.root, 'Coglatas.Infrastructure.dll')),
  frontendFiles: frontend.count, backendFiles: backend.count, migrations: 122,
};
writeFileSync(join(scratch, 'verified-product.json'), `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' });
const { product, frontend: frontendPath, backend: backendPath, frontendInventory, backendInventory, ...sanitized } = manifest;
writeFileSync(join(scratch, 'build-sanitized.json'), `${JSON.stringify({ stage: 'exact-build-sealed', exitCode: 0,
  ...sanitized }, null, 2)}\n`, { flag: 'wx' });
NODE

cd "$runner_checkout"
