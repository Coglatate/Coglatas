#!/usr/bin/env bash
set -euo pipefail
umask 077

script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
source "$script_dir/qualification-pin.sh"
readonly revision=$source_sha tree=$tree_sha
pg_version=18.7
pg_archive_sha=441dfae4280cae3e0425e5f876f80559fb0731c140f1aae22b3e5a54d0411bfd

if [[ "$attribution_source_approved" != true || "$source_scope" != 'integration-task-history-9bee4ed' ]]; then
  echo 'An approved exact stock Shell Task-history source pin is required.' >&2
  exit 2
fi
if [[ ( $# != 3 && $# != 4 ) || "$(uname -s)" != Darwin || "$(uname -m)" != arm64 ||
    "${GITHUB_ACTIONS:-}" != true || "${RUNNER_ENVIRONMENT:-}" != github-hosted ||
    "${RUNNER_OS:-}" != macOS || "${RUNNER_ARCH:-}" != ARM64 ||
    ! "$(sw_vers -productVersion)" =~ ^26([.]|$) || "$EUID" == 0 ]]; then
  echo 'The Cocoa stock Shell helper requires three paths and the standard hosted macOS ARM64 job.' >&2
  exit 2
fi

product=$1
scratch=$2
manifest=$3
cache="$scratch/browsers"
stage_mode=stage
engine_receipt=
if [[ $# = 4 ]]; then
  [[ "$4" = --prospective-r2413 ]] || exit 2
  cache="$scratch/prospective-browsers"
  stage_mode=stage-prospective-r2413
  engine_receipt=',"engineArm":"prospective-r2413","playwrightVersion":"1.66.1","webkitRevision":"2413"'
fi
entry="$script_dir/stock-shell-stage.mjs"
if [[ "$scratch" != /* || "$scratch" = / || ! -d "$scratch" || ! -O "$scratch" ||
    -L "$scratch" || "$(cd "$scratch" && pwd -P)" != "$scratch" ||
    "$scratch" != "$(cd "${RUNNER_TEMP:?}" && pwd -P)"/* ||
    "$product" != "$scratch/product" || "$manifest" != "$scratch/verified-product.json" ||
    "${PLAYWRIGHT_BROWSERS_PATH:-}" != "$cache" || ! -d "$cache" ||
    "$(cd "$cache" && pwd -P)" != "$cache" ||
    -e "$scratch/restricted" || -L "$scratch/restricted" ||
    -e "$scratch/receipt.json" || -L "$scratch/receipt.json" ]]; then
  echo 'Cocoa stock Shell paths must be fresh and owned beneath the job scratch directory.' >&2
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
seed_started=false
seed_stopped=false
overlay_verified=false
host_stopped=null
database_dropped=null
cluster_stopped=null
fixture_verified=false
archive_probe=null
migrations=null
runner_attempts=0
runner_exit=null
runner_receipts_verified=false
attribution_pins_verified=false
database=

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
  if [[ -n "$host_pid" ]]; then
    host_stopped=false
    if stop_group "$host_pid" && port_closed "$app_port"; then
      host_stopped=true
    else
      cleanup_failed=true
    fi
  fi
  if [[ "$seed_started" = true && "$seed_stopped" = false ]]; then
    if [[ "$host_stopped" = true ]]; then seed_stopped=true; else cleanup_failed=true; fi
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
      "$seed_stopped" != true || "$overlay_verified" != true ||
      "$fixture_verified" != true || "$archive_probe" != 401 || "$migrations" != 122 ||
      "$host_stopped" != true || "$database_dropped" != true || "$cluster_stopped" != true ]]; then
    status=failed
    result=1
  fi
  local task_history_summary="$scratch/task-history-attribution-sanitized.json"
  local session_log=
  if [[ "$host_stopped" = true && -f "$private/session-host.log" && ! -L "$private/session-host.log" ]]; then
    session_log="$private/session-host.log"
  fi
  if ! "${node_bin:-node}" "$script_dir/task-history/normalize.mjs" "$private/task-history-browser.json" \
      "$task_history_summary" "$session_log" "$attribution_pins_verified" "$status"; then
    if [[ ! -e "$task_history_summary" && ! -L "$task_history_summary" ]]; then
      ( set -C; printf '{"schemaVersion":1,"scope":"Cocoa stock Task-history attribution","status":"unqualified","ingressAttributionStatus":"unqualified","observationReasons":["normalization-unavailable"]}\n' > "$task_history_summary" )
    fi
  fi
  printf '{"scope":"cocoa-stock-shell-strict","source":"%s","tree":"%s","sourceScope":"%s"%s,"status":"%s","stage":"%s","postgresOrigin":"%s","postgresVersion":%s,"migrations":%s,"fixtureVerified":%s,"unauthenticatedSessionStatus":%s,"seedHostStopped":%s,"guardedOverlayApplied":%s,"runnerAttempts":%s,"runnerExit":%s,"runnerReceiptsVerified":%s,"cleanup":{"hostStopped":%s,"databaseDropped":%s,"clusterStopped":%s,"failed":%s}}\n' \
    "$revision" "$tree" "$source_scope" "$engine_receipt" "$status" "$stage" "$pg_origin" "$observed_pg_version" "$migrations" "$fixture_verified" \
    "$archive_probe" "$seed_stopped" "$overlay_verified" "$runner_attempts" "$runner_exit" "$runner_receipts_verified" \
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
  "$node_bin" --input-type=module - "$scratch" "$manifest" "$entry" "$revision" "$tree" "$source_scope" <<'NODE'
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join, relative } from 'node:path';

const [scratch, manifest, entry, source, tree, sourceScope] = process.argv.slice(2);
const assert = (condition) => {
  if (!condition) throw new Error('Exact Cocoa stock Shell artifact identity mismatch.');
};
const file = (path) => {
  assert(lstatSync(path).isFile() && realpathSync(path) === path);
  return readFileSync(path);
};
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const metadata = JSON.parse(file(manifest));
for (const [key, value] of Object.entries({
  source, tree, sourceScope, product: join(scratch, 'product'), frontend: join(scratch, 'frontend'),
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

stage=verify-stock-fixture-sources
bundle="$private/stock-shell"
mkdir -m 700 "$bundle" || exit 1
"$node_bin" "$entry" "$stage_mode" "$product" "$bundle" || exit 1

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
seed_password="Shell3734!$(openssl rand -hex 24)"
database="coglatas_shell_3734_$(openssl rand -hex 5)"
[[ "$pg_password" =~ ^[0-9a-f]{48}$ && "$seed_password" =~ ^Shell3734![0-9a-f]{48}$ &&
    "$database" =~ ^coglatas_shell_3734_[0-9a-f]{10}$ ]] || exit 1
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
# The stock expiry assertion calls the native psql client on this exact port.
pg_port=45432
app_port=$(port)
[[ "$pg_port" =~ ^[0-9]{1,5}$ && "$app_port" =~ ^[0-9]{1,5}$ && "$pg_port" != "$app_port" ]]
port_closed "$pg_port" || exit 1
port_closed "$app_port" || exit 1
origin="http://127.0.0.1:$app_port"
run_bounded 45 "$pg_bin/initdb" -D "$cluster" --username=coglatas_smoke --pwfile="$password_file" \
  --auth-host=scram-sha-256 --auth-local=scram-sha-256 --locale=C --encoding=UTF8 || exit 1
rm -f "$password_file"
pg_start_attempted=true
"$pg_bin/pg_ctl" -D "$cluster" -o "-h 127.0.0.1 -p $pg_port -c unix_socket_directories=''" \
  -l "$private/postgres.log" -w -t 30 start || exit 1
database_attempted=true
run_bounded 15 pg_command createdb -- "$database" || exit 1

application_environment() {
  clean_exported_environment || return 1
  export ASPNETCORE_ENVIRONMENT=Test DOTNET_ENVIRONMENT=Test ASPNETCORE_URLS="$origin" ASPNETCORE_WEBROOT="$frontend"
  export ConnectionStrings__DefaultConnection="Host=127.0.0.1;Port=$pg_port;Database=$database;Username=coglatas_smoke;Password=$pg_password"
  export Tenancy__AppMode=SaaS Tenancy__DefaultTenantSlug=security-alpha Tenancy__TenantResolutionStrategy=Session
  export Tenancy__AllowTenantSwitching=true Tenancy__AllowDevelopmentHeaderTenantResolution=false
  export Tenancy__AllowDevelopmentHeaderInProduction=false Tenancy__SeedOnStartup=false UiShell__SeedOnStartup=false
  export FileStorage__Provider=LocalFileSystem FileStorage__RootPath="$private/files" DataProtection__KeysPath="$private/keys"
  export Security__RequireHttps=false Security__EnableHsts=false Security__CookieSecurePolicy=SameAsRequest
  export Security__EnableCsrfProtection=true
  export COGLATAS_BROWSER_SMOKE_SEED_ENABLED=false COGLATAS_BROWSER_SMOKE_RESPONSE_GATE_ENABLED=false
  export SecurityCiFixture__Enabled=false SecurityCiFixture__Password='' COGLATAS_SECURITY_CI_FIXTURE_ENABLED=false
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
  local phase=$1
  application_environment || exit 1
  if [[ "$phase" = seed ]]; then
    export Tenancy__TenantResolutionStrategy=HeaderForDevelopmentOnly
    export Tenancy__AllowDevelopmentHeaderTenantResolution=true Tenancy__DevelopmentTenantHeaderName=X-Tenant-Slug
    export SecurityCiFixture__Enabled=true SecurityCiFixture__Password="$seed_password"
  fi
  cd "$backend" || exit 1
  if [[ "$phase" = session ]]; then
    exec /usr/bin/env 'Logging__Console__LogLevel__Default=Warning' \
      'Logging__Console__LogLevel__Microsoft.AspNetCore.Hosting.Diagnostics=Information' \
      'Logging__Console__FormatterName=json' 'Logging__Console__FormatterOptions__TimestampFormat=O' \
      'Logging__Console__FormatterOptions__UseUtcTimestamp=true' 'Logging__Console__FormatterOptions__IncludeScopes=true' \
      "$dotnet_bin" Coglatas.Web.dll
  fi
  exec "$dotnet_bin" Coglatas.Web.dll
)

loopback_curl=(curl --disable --noproxy '*' --silent --show-error --max-time 4)

wait_host() {
  local deadline=$((SECONDS + 60))
  while ! "${loopback_curl[@]}" --fail "$origin/health/ready" >"$private/health.json" 2>"$private/readiness.log"; do
    kill -0 "$host_pid" || return 1
    (( SECONDS < deadline )) || return 1
    sleep 0.25
  done
}

stage=bootstrap-sec02-test-fixture
port_closed "$app_port" || exit 1
start_host seed >"$private/sec02-seed-host.log" 2>&1 &
host_pid=$!
seed_started=true
wait_host || exit 1
stop_group "$host_pid" || exit 1
port_closed "$app_port" || exit 1
seed_stopped=true
host_pid=

stage=apply-reviewed-disposable-fixture-overlay
alternate_workspace=$("$node_bin" --input-type=module -e 'import { randomUUID } from "node:crypto"; console.log(randomUUID());')
run_bounded 25 pg_command psql -XqAt -d "$database" -v disposable=yes -v "alternate_workspace_id=$alternate_workspace" \
  -f "$bundle/app-shell-sec02-overlay.sql" >"$private/stock-graph.json" 2>"$private/stock-graph.stderr" || exit 1
"$node_bin" "$entry" fixture "$bundle" "$manifest" "$private/stock-graph.json" "$origin" "$database" || exit 1
overlay_verified=true

stage=start-stock-session-host
port_closed "$app_port" || exit 1
start_host session >"$private/session-host.log" 2>&1 &
host_pid=$!
wait_host || exit 1

stage=verify-exact-served-fixture
for route in login index.html; do
  "${loopback_curl[@]}" --fail "$origin/app/$route" -o "$private/served-index.html" || exit 1
  cmp "$frontend/index.html" "$private/served-index.html" || exit 1
done
archive_probe=$("${loopback_curl[@]}" --output /dev/null --write-out '%{http_code}' \
  --header 'X-Tenant-Slug: security-beta' "$origin/api/auth/me")
[[ "$archive_probe" =~ ^[1-5][0-9][0-9]$ ]] || { archive_probe=null; exit 1; }
[[ "$archive_probe" = 401 ]] || exit 1
fixture_verified=true

strict_browser() (
  clean_exported_environment || exit 1
  export COGLATAS_SHELL_ENGINE=webkit COGLATAS_SHELL_DISPOSABLE=1
  export COGLATAS_SHELL_TASK_HISTORY_OBSERVATION="$private/task-history-browser.json"
  export COGLATAS_SHELL_PSQL="$pg_bin/psql" PGPASSWORD="$pg_password" PGCONNECT_TIMEOUT=3
  export COGLATAS_SHELL_DUAL_EMAIL=security-alpha-member@example.test COGLATAS_SHELL_DUAL_PASSWORD="$seed_password"
  export COGLATAS_SHELL_DENIED_EMAIL=security-alpha-restricted@example.test COGLATAS_SHELL_DENIED_PASSWORD="$seed_password"
  export COGLATAS_SHELL_EXPIRY_EMAIL=security-alpha-owner@example.test COGLATAS_SHELL_EXPIRY_PASSWORD="$seed_password"
  cd "$product" || exit 1
  exec "$node_bin" "$bundle/app-shell-real-acceptance.mjs" "$bundle/fixture.json" "$bundle/browser-stock.json"
)
stage=maintained-stock-shell-runner
runner_attempts=1
runner_exit=0
run_bounded 600 strict_browser >"$private/browser.log" 2>&1 || runner_exit=$?
if verify_inputs; then attribution_pins_verified=true; fi
"$node_bin" "$entry" summarize "$bundle/browser-stock.json" "$scratch/shell-browser-sanitized.json" || exit 1
if [[ "$runner_exit" != 0 ]]; then exit 1; fi

stage=verify-stock-browser-receipt
"$node_bin" "$entry" verify "$bundle/browser-stock.json" "$manifest" || exit 1
runner_receipts_verified=true
stage=verify-post-run-identity
[[ "$attribution_pins_verified" = true ]] || exit 1
stage=complete
status=passed\
