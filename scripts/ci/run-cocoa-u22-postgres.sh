#!/usr/bin/env bash
set -euo pipefail
umask 077

# Optional evidence runner. Invoke only on the disposable GitHub-hosted macOS job.
revision=ca0fdc2ef1d940e959cd22d1be412c6c6994d586
tree=d021e4cb55254704e53389ae0b99738eb4c56a7d
pg_version=18.7
pg_archive_sha=441dfae4280cae3e0425e5f876f80559fb0731c140f1aae22b3e5a54d0411bfd

if [[ ( $# != 4 && $# != 5 ) || "$(uname -s)" != Darwin || "$(uname -m)" != arm64 ||
    "${GITHUB_ACTIONS:-}" != true || "${RUNNER_ENVIRONMENT:-}" != github-hosted ||
    "${RUNNER_OS:-}" != macOS || "${RUNNER_ARCH:-}" != ARM64 || "$EUID" == 0 ]]; then
  echo 'The Cocoa U-22 helper requires four paths and the standard hosted macOS ARM64 job.' >&2
  exit 2
fi

product=$1
scratch=$2
manifest=$3
entry=$4
arm=repository-pinned
expected_playwright=1.64.1
expected_webkit=2370
project_create_observation=false
if [[ $# = 5 ]]; then
  [[ "$5" = --prospective-r2413 || "$5" = --prospective-project-create-observation ]] || exit 2
  if [[ "$5" = --prospective-project-create-observation ]]; then
    project_create_observation=true
  fi
  arm=prospective-r2413
  expected_playwright=1.66.1
  expected_webkit=2413
fi
script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
if [[ "$scratch" != /* || "$scratch" = / || ! -d "$scratch" || ! -O "$scratch" ||
    -L "$scratch" || "$(cd "$scratch" && pwd -P)" != "$scratch" ||
    "$scratch" != "$(cd "${RUNNER_TEMP:?}" && pwd -P)"/* ||
    "$product" != "$scratch/product" || "$manifest" != "$scratch/verified-product.json" ||
    "$entry" != "$script_dir/cocoa-u22-stage/run.mjs" ||
    -e "$scratch/restricted" || -L "$scratch/restricted" ||
    -e "$scratch/receipt.json" || -L "$scratch/receipt.json" ]]; then
  echo 'Cocoa U-22 paths must be fresh and owned beneath the job scratch directory.' >&2
  exit 2
fi
private="$scratch/restricted"
mkdir -m 700 "$private"
exec >"$private/lifecycle.log" 2>&1

stage=preflight
status=failed
pg_origin=unknown
observed_pg_version=null
cluster="$private/pg-data"
host_pid=
child_pid=
app_port=
pg_port=
pg_start_attempted=false
database_attempted=false
host_started=false
host_stopped=null
database_dropped=null
cluster_stopped=null
fixture_verified=false
archive_probe=null
migrations=null
runner_attempts=0
runner_exit=null
runner_receipts_verified=false
database=coglatas_smoke_u22

port_closed() {
  local result=0
  /usr/sbin/lsof -nP -iTCP:"$1" -sTCP:LISTEN >"$private/listener.log" 2>"$private/listener.stderr" || result=$?
  [[ "$result" = 1 && ! -s "$private/listener.log" && ! -s "$private/listener.stderr" ]]
}

# The noninteractive job-control shell assigns an owned process group to each
# background launch. Stop descendants too, even when the direct child has exited.
stop_group() {
  local pid=$1 deadline
  if kill -0 -- "-$pid" 2>/dev/null; then
    kill -TERM -- "-$pid" 2>/dev/null || true
    deadline=$((SECONDS + 8))
    while kill -0 -- "-$pid" 2>/dev/null && (( SECONDS < deadline )); do sleep 0.2; done
    if kill -0 -- "-$pid" 2>/dev/null; then
      kill -KILL -- "-$pid" 2>/dev/null || true
      deadline=$((SECONDS + 4))
      while kill -0 -- "-$pid" 2>/dev/null && (( SECONDS < deadline )); do sleep 0.2; done
    fi
  fi
  if kill -0 -- "-$pid" 2>/dev/null; then return 1; fi
  wait "$pid" 2>/dev/null || true
}

run_bounded() {
  local limit=$1 result=0 deadline
  shift
  "$@" &
  child_pid=$!
  deadline=$((SECONDS + limit))
  while kill -0 "$child_pid" 2>/dev/null && (( SECONDS < deadline )); do sleep 0.2; done
  if kill -0 "$child_pid" 2>/dev/null; then
    result=124
  else
    wait "$child_pid" || result=$?
  fi
  stop_group "$child_pid" || return 125
  child_pid=
  return "$result"
}

clean_exported_environment() {
  local name
  # Retain only system/tool resolution and the job-owned Playwright cache path.
  # App settings, proxy and package overrides, cloud variables and tokens are removed.
  for name in $(compgen -e); do
    case "$name" in
      PATH|HOME|TMPDIR|DOTNET_ROOT|DOTNET_ROOT_ARM64|PLAYWRIGHT_BROWSERS_PATH) ;;
      *) unset "$name" 2>/dev/null || [[ "$name" = SHELLOPTS || "$name" = BASHOPTS || "$name" = UID || "$name" = EUID || "$name" = PPID ]] || return 1 ;;
    esac
  done
  export LC_ALL=C TZ=UTC DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_NOLOGO=1
}

pg_command() (
  clean_exported_environment || exit 1
  export PGPASSWORD="$pg_password" PGCONNECT_TIMEOUT=3 PGOPTIONS='-c statement_timeout=10000'
  command=$1
  shift
  exec "$pg_bin/$command" -h 127.0.0.1 -p "$pg_port" -w -U coglatas_smoke "$@"
)

finish() {
  local result=$? cleanup_failed=false
  trap - EXIT
  trap '' INT TERM HUP
  set +e
  if [[ -n "$child_pid" ]]; then
    stop_group "$child_pid" || cleanup_failed=true
  fi
  if [[ "$host_started" = true ]]; then
    host_stopped=false
    if stop_group "$host_pid" && port_closed "$app_port"; then
      host_stopped=true
    else
      cleanup_failed=true
    fi
  fi
  if [[ "$database_attempted" = true ]]; then
    database_dropped=false
    if run_bounded 15 pg_command dropdb --if-exists -- "$database" >"$private/dropdb.log" 2>&1; then
      if [[ "$(pg_command psql -XqAt -d postgres -c "select count(*) from pg_database where datname = '$database';" 2>>"$private/dropdb.log")" = 0 ]]; then
        database_dropped=true
      fi
    fi
    [[ "$database_dropped" = true ]] || cleanup_failed=true
  fi
  if [[ "$pg_start_attempted" = true ]]; then
    cluster_stopped=false
    if [[ -f "$cluster/postmaster.pid" ]]; then
      "$pg_bin/pg_ctl" -D "$cluster" -m fast -w -t 20 stop >"$private/pg-stop.log" 2>&1
    fi
    local pg_status=0
    "$pg_bin/pg_ctl" -D "$cluster" status >>"$private/pg-stop.log" 2>&1 || pg_status=$?
    if [[ "$pg_status" = 3 && ! -e "$cluster/postmaster.pid" ]] && port_closed "$pg_port"; then
      cluster_stopped=true
    else
      cleanup_failed=true
    fi
  fi
  if [[ "$cleanup_failed" = true ]]; then
    status=failed
    result=1
  fi
  if [[ "$result" != 0 || "$status" != passed || "$stage" != complete ||
      "$runner_attempts" != 1 || "$runner_exit" != 0 || "$runner_receipts_verified" != true ||
      "$fixture_verified" != true || "$archive_probe" != 401 || "$migrations" != 122 ||
      "$host_stopped" != true || "$database_dropped" != true || "$cluster_stopped" != true ]]; then
    status=failed
    result=1
  fi
  printf '{"scope":"cocoa-u22-strict","source":"%s","tree":"%s","engineArm":"%s","playwrightVersion":"%s","webkitRevision":"%s","status":"%s","stage":"%s","postgresOrigin":"%s","postgresVersion":%s,"migrations":%s,"fixtureVerified":%s,"unauthenticatedArchiveProbeStatus":%s,"runnerAttempts":%s,"runnerExit":%s,"runnerReceiptsVerified":%s,"cleanup":{"hostStopped":%s,"databaseDropped":%s,"clusterStopped":%s,"failed":%s}}\n' \
    "$revision" "$tree" "$arm" "$expected_playwright" "$expected_webkit" "$status" "$stage" "$pg_origin" "$observed_pg_version" "$migrations" "$fixture_verified" \
    "$archive_probe" "$runner_attempts" "$runner_exit" "$runner_receipts_verified" \
    "$host_stopped" "$database_dropped" "$cluster_stopped" "$cleanup_failed" \
    >"$private/receipt.tmp" && mv "$private/receipt.tmp" "$scratch/receipt.json" || result=1
  exit "$result"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP
set -m

stage=verify-product-inputs
frontend="$scratch/frontend"
backend="$scratch/backend"
node_bin=$(command -v node)
dotnet_bin=$(command -v dotnet)
[[ -x "$node_bin" && -x "$dotnet_bin" && -x /usr/sbin/lsof ]]
verify_inputs() {
  [[ "$(git -C "$product" rev-parse HEAD)" = "$revision" ]] || return 1
  [[ "$(git -C "$product" rev-parse 'HEAD^{tree}')" = "$tree" ]] || return 1
  local changes
  changes=$(git -C "$product" status --porcelain --untracked-files=no) || return 1
  [[ -z "$changes" ]] || return 1
  "$node_bin" --input-type=module - "$scratch" "$manifest" "$entry" "$revision" "$tree" <<'NODE'
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join, relative } from 'node:path';

const [scratch, manifest, entry, source, tree] = process.argv.slice(2);
const assert = (condition) => {
  if (!condition) throw new Error('Exact Cocoa U-22 artifact identity mismatch.');
};
const file = (path) => {
  assert(lstatSync(path).isFile() && realpathSync(path) === path);
  return readFileSync(path);
};
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const metadata = JSON.parse(file(manifest));
for (const [key, value] of Object.entries({
  source, tree, product: join(scratch, 'product'), frontend: join(scratch, 'frontend'),
  backend: join(scratch, 'backend'), frontendInventory: join(scratch, 'frontend.sha256'),
  backendInventory: join(scratch, 'backend.sha256'), migrations: 122,
})) assert(metadata[key] === value);
assert(realpathSync(metadata.product) === metadata.product);
file(entry);

function inventory(directory, listPath, listHash, fileCount) {
  assert(realpathSync(directory) === directory);
  const bytes = file(listPath);
  assert(hash(bytes) === listHash && Number.isSafeInteger(fileCount) && fileCount > 0);
  const names = new Set();
  for (const line of bytes.toString('utf8').trimEnd().split('\n')) {
    const match = /^([0-9a-f]{64})  ([\w.@/+ -]+)$/.exec(line);
    assert(match);
    const [, expected, name] = match;
    const path = join(directory, name);
    assert(relative(directory, path) === name && !name.startsWith('../') && !names.has(name));
    assert(hash(file(path)) === expected);
    names.add(name);
  }
  let audited = 0;
  function walk(directoryPath) {
    for (const item of readdirSync(directoryPath, { withFileTypes: true })) {
      const path = join(directoryPath, item.name);
      if (item.isDirectory()) walk(path);
      else {
        assert(item.isFile() && names.has(relative(directory, path)));
        audited++;
      }
    }
  }
  walk(directory);
  assert(audited === fileCount && audited === names.size);
}
inventory(metadata.frontend, metadata.frontendInventory, metadata.frontendInventorySha256, metadata.frontendFiles);
inventory(metadata.backend, metadata.backendInventory, metadata.backendInventorySha256, metadata.backendFiles);
assert(metadata.frontendFiles === 115);
assert(hash(file(join(metadata.frontend, 'index.html'))) === metadata.frontendIndexSha256);
assert(file(join(metadata.backend, 'source-sha')).toString().trim() === source);
for (const [assembly, project, sha] of [
  ['Coglatas.Web.dll', 'Coglatas.Web', metadata.backendAssemblySha256],
  ['Coglatas.Infrastructure.dll', 'Coglatas.Infrastructure', metadata.migrationAssemblySha256],
]) {
  assert(hash(file(join(metadata.backend, assembly))) === sha);
  assert(hash(file(join(metadata.product, 'src', project, 'bin/Release/net11.0', assembly))) === sha);
}
NODE
}
verify_inputs || exit 1

stage=resolve-postgresql
has_pinned_postgres() {
  local bin=$1 program
  for program in postgres initdb pg_ctl pg_config psql createdb dropdb; do
    [[ -x "$bin/$program" ]] || return 1
    [[ "$("$bin/$program" --version)" =~ (^|[[:space:]])18\.7($|[[:space:]]) ]] || return 1
  done
  [[ -f "$("$bin/pg_config" --sharedir)/extension/pgcrypto.control" ]]
  local module="$("$bin/pg_config" --pkglibdir)/pgcrypto"
  [[ -f "$module.so" || -f "$module.dylib" ]]
}

stock_pg=$(command -v pg_config || true)
stock_bin=
if [[ -n "$stock_pg" ]]; then stock_bin=$("$stock_pg" --bindir); fi
if [[ -n "$stock_bin" ]] && has_pinned_postgres "$stock_bin"; then
  pg_bin=$stock_bin
  pg_origin=stock-exact
else
  stage=verify-postgresql-source
  archive="$private/postgresql-18.7.tar.bz2"
  curl --disable --noproxy '*' --fail --silent --show-error --proto '=https' --max-time 120 \
    https://ftp.postgresql.org/pub/source/v18.7/postgresql-18.7.tar.bz2 -o "$archive"
  printf '%s  %s\n' "$pg_archive_sha" "$archive" | shasum -a 256 --check
  tar -xjf "$archive" -C "$private"
  stage=build-native-postgresql
  openssl_prefix=$(brew --prefix openssl@3)
  [[ -d "$openssl_prefix/lib/pkgconfig" && -x "$openssl_prefix/bin/openssl" ]]
  pg_prefix="$private/pg-install"
  build_postgresql() (
    cd "$private/postgresql-18.7" || exit 1
    export PKG_CONFIG_PATH="$openssl_prefix/lib/pkgconfig"
    export CPPFLAGS="-I$openssl_prefix/include" LDFLAGS="-L$openssl_prefix/lib"
    ./configure --prefix="$pg_prefix" --with-openssl --without-icu --without-readline &&
      make -j2 && make install && make -C contrib/pgcrypto all install
  )
  run_bounded 1200 build_postgresql >"$private/postgresql-build.log" 2>&1
  pg_bin="$pg_prefix/bin"
  has_pinned_postgres "$pg_bin"
  pg_origin=source-sha256
fi

stage=initialize-owned-postgresql
password_file="$private/postgres-password"
pg_password=$(openssl rand -hex 24)
seed_password="Pilot3741!$(openssl rand -hex 24)"
[[ "$pg_password" =~ ^[0-9a-f]{48}$ && "$seed_password" =~ ^Pilot3741![0-9a-f]{48}$ ]]
printf '%s\n' "$pg_password" >"$password_file"
port() {
  "$node_bin" --input-type=module -e '
    import { createServer } from "node:net";
    const socket = createServer();
    socket.listen(0, "127.0.0.1", () => {
      const address = socket.address().port;
      socket.close(() => console.log(address));
    });
  '
}
pg_port=$(port)
app_port=$(port)
[[ "$pg_port" =~ ^[0-9]{1,5}$ && "$app_port" =~ ^[0-9]{1,5}$ && "$pg_port" != "$app_port" ]]
port_closed "$pg_port"
port_closed "$app_port"
origin="http://127.0.0.1:$app_port"
run_bounded 45 "$pg_bin/initdb" -D "$cluster" --username=coglatas_smoke --pwfile="$password_file" \
  --auth-host=scram-sha-256 --auth-local=scram-sha-256 --locale=C --encoding=UTF8
rm -f "$password_file"
pg_start_attempted=true
"$pg_bin/pg_ctl" -D "$cluster" -o "-h 127.0.0.1 -p $pg_port -c unix_socket_directories=''" \
  -l "$private/postgres.log" -w -t 30 start
database_attempted=true
run_bounded 15 pg_command createdb -- "$database"

application_environment() {
  clean_exported_environment || return 1
  export ASPNETCORE_ENVIRONMENT=Test DOTNET_ENVIRONMENT=Test ASPNETCORE_URLS="$origin" ASPNETCORE_WEBROOT="$frontend"
  export ConnectionStrings__DefaultConnection="Host=127.0.0.1;Port=$pg_port;Database=$database;Username=coglatas_smoke;Password=$pg_password"
  export Tenancy__AppMode=OnPremSingleTenant Tenancy__DefaultTenantSlug=default Tenancy__TenantResolutionStrategy=ConfigDefault
  export Tenancy__AllowTenantSwitching=false Tenancy__AllowDevelopmentHeaderTenantResolution=false
  export Tenancy__AllowDevelopmentHeaderInProduction=false Tenancy__SeedOnStartup=false UiShell__SeedOnStartup=false
  export FileStorage__Provider=LocalFileSystem FileStorage__RootPath="$private/files" DataProtection__KeysPath="$private/keys"
  export Security__RequireHttps=false Security__EnableHsts=false Security__CookieSecurePolicy=SameAsRequest
  export Security__EnableCsrfProtection=true Security__EnableRateLimiting=false
  export COGLATAS_BROWSER_SMOKE_EMAIL=e2e-user@example.test COGLATAS_BROWSER_SMOKE_PASSWORD="$seed_password"
  export COGLATAS_BROWSER_SMOKE_SEED_ENABLED=false COGLATAS_BROWSER_SMOKE_RESPONSE_GATE_ENABLED=false
  export SecurityCiFixture__Enabled=false COGLATAS_SECURITY_CI_FIXTURE_ENABLED=false
  export COGLATAS_DEMO_DATASET_ENABLED=false COGLATAS_SEED_ADMIN_ENABLED=false
}

migrate() (
  application_environment || exit 1
  cd "$product" || exit 1
  exec "$dotnet_bin" ef database update --no-build --configuration Release \
    --project src/Coglatas.Infrastructure --startup-project src/Coglatas.Web
)
stage=migrate-exact-runtime
run_bounded 150 migrate >"$private/migration.log" 2>&1 || exit 1
[[ "$(pg_command psql -XqAt -d "$database" -c 'SHOW server_version;')" =~ ^18\.7($|[[:space:]]) ]] || exit 1
observed_pg_version='"18.7"'
[[ "$(pg_command psql -XqAt -d "$database" -c 'select count(*) from "__EFMigrationsHistory";')" = 122 ]] || exit 1
migrations=122

start_host() (
  application_environment || exit 1
  export Tenancy__SeedOnStartup=true UiShell__SeedOnStartup=true
  export COGLATAS_BROWSER_SMOKE_SEED_ENABLED=true COGLATAS_BROWSER_SMOKE_RESPONSE_GATE_ENABLED=true
  cd "$backend" || exit 1
  exec "$dotnet_bin" Coglatas.Web.dll
)
stage=start-owned-test-host
port_closed "$app_port"
start_host >"$private/host.log" 2>&1 &
host_pid=$!
host_started=true
deadline=$((SECONDS + 60))
loopback_curl=(curl --disable --noproxy '*' --silent --show-error --max-time 4)
while ! "${loopback_curl[@]}" --fail "$origin/health/ready" >"$private/health.json" 2>"$private/readiness.log"; do
  kill -0 "$host_pid" || exit 1
  (( SECONDS < deadline )) || exit 1
  sleep 0.25
done

stage=verify-exact-served-fixture
for route in login workspaces; do
  "${loopback_curl[@]}" --fail "$origin/app/$route" -o "$private/served-index.html" || exit 1
  cmp "$frontend/index.html" "$private/served-index.html" || exit 1
done
archive_probe=$("${loopback_curl[@]}" --output /dev/null --write-out '%{http_code}' \
  "$origin/internal/browser-smoke/authorization-outbox")
[[ "$archive_probe" =~ ^[1-5][0-9][0-9]$ ]] || { archive_probe=null; exit 1; }
[[ "$archive_probe" = 401 ]] || exit 1
fixture_verified=true

strict_browser() (
  clean_exported_environment || exit 1
  export PLAYWRIGHT_BASE_URL="$origin" COGLATAS_REAL_BACKEND_SMOKE=1
  export COGLATAS_BROWSER_SMOKE_EMAIL=e2e-user@example.test COGLATAS_BROWSER_SMOKE_PASSWORD="$seed_password"
  cd "$product" || exit 1
  if [[ "$project_create_observation" = true ]]; then
    exec "$node_bin" "$entry" "$product" "$private/playwright" --prospective-project-create-observation
  fi
  if [[ "$arm" = prospective-r2413 ]]; then
    exec "$node_bin" "$entry" "$product" "$private/playwright" --prospective-r2413
  fi
  exec "$node_bin" "$entry" "$product" "$private/playwright"
)
stage=prepare-owned-runner-output
mkdir -m 700 "$private/playwright" || exit 1

stage=maintained-strict-runner
runner_attempts=1
runner_exit=0
run_bounded 420 strict_browser >"$private/browser.log" 2>&1 || runner_exit=$?
if [[ "$runner_exit" != 0 ]]; then exit 1; fi

verify_runner_receipts() {
  "$node_bin" --input-type=module - "$private/playwright/cocoa-u22" "$revision" "$tree" "$arm" "$expected_playwright" "$expected_webkit" <<'NODE'
import assert from 'node:assert/strict';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

const [root, productRevision, productTree, arm, playwrightVersion, webkitRevision] = process.argv.slice(2);
function receipt(filename) {
  const path = join(root, filename);
  const stat = lstatSync(path);
  assert(stat.isFile() && stat.size > 0 && stat.size <= 16 * 1024 && realpathSync(path) === path);
  return JSON.parse(readFileSync(path, 'utf8'));
}
function requireFields(value, expected) {
  for (const [name, field] of Object.entries(expected)) assert.equal(value?.[name], field, name);
}
const stage = receipt('staging-sanitized.json');
requireFields(stage, {
  scope: 'Exact Cocoa WebKit U-22 strict PostgreSQL journey',
  productRevision, productTree, playwrightVersion, project: 'webkit-desktop',
  platform: 'darwin', architecture: 'arm64', mode: 'runtime', workers: 1, retries: 0,
  stage: 'complete', status: 'passed', discovered: 1, testRuns: 1,
});
requireFields(stage.webkit, { revision: webkitRevision, browserVersion: '27.2' });
if (arm === 'prospective-r2413') {
  requireFields(stage, { engineArm: arm });
  requireFields(stage.prospectiveEngine, {
    name: arm, version: playwrightVersion, revision: webkitRevision, moduleResolution: 'single-scratch-graph',
  });
  assert.match(stage.prospectiveEngine.lockfileSha256, /^[0-9a-f]{64}$/u);
} else {
  requireFields(stage, { engineArm: undefined, prospectiveEngine: undefined });
}
const browser = receipt('browser-sanitized.json');
requireFields(browser, { scope: 'optional real U-22 Task-detail diagnostic', status: 'passed', discovered: 1 });
assert(Array.isArray(browser.attempts) && browser.attempts.length === 1);
const [attempt] = browser.attempts;
requireFields(attempt, { exactCase: true, engine: 'webkit-desktop', outcome: 'passed', retry: 0 });
requireFields(attempt.diagnostic, { status: 'checks-observed', stage: 'complete', browserVersion: '27.2' });
const checks = attempt.diagnostic.checkpoints;
const initial = checks?.initialVersion;
assert(Number.isSafeInteger(initial) && initial > 0 && initial <= Number.MAX_SAFE_INTEGER - 2);
requireFields(checks, {
  ownerSaveStatus: 200, persistedVersion: initial + 1, earlierVersionSent: initial + 1,
  competingSaveStatus: 200, competingVersion: initial + 2, staleStatus: 409, conflictRecovered: true,
  viewerReadStatus: 200, viewerWriteStatus: 403, viewerWriteCsrfPresent: true,
  viewerDenialLeftStateUnchanged: true,
});
NODE
}
stage=verify-strict-runner-receipts
verify_runner_receipts || exit 1
runner_receipts_verified=true

stage=verify-post-run-identity
verify_inputs || exit 1
stage=complete
status=passed
