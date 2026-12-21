#!/usr/bin/env bash
set -Eeuo pipefail

container="${POSTGRES_CONTAINER:?The workflow must supply its disposable PostgreSQL service container.}"
reports="$(mktemp -d "${RUNNER_TEMP:?}/coglatas-shard-trial.XXXXXXXX")"
project=tests/Coglatas.Tests/Coglatas.Tests.csproj
postgres_filter='FullyQualifiedName~Coglatas.Tests.PostgreSql.'
architecture_filter='FullyQualifiedName~Coglatas.Tests.SecurityArchitecture.'
remaining_filter='FullyQualifiedName!~Coglatas.Tests.PostgreSql.&FullyQualifiedName!~Coglatas.Tests.SecurityArchitecture.'

setup_database() {
  local database="$1"
  docker exec "$container" createdb -U coglatas_ci "$database"
  ConnectionStrings__DefaultConnection="Host=127.0.0.1;Port=5432;Database=$database;Username=coglatas_ci;Password=coglatas_ci_password" \
    dotnet ef database update --project src/Coglatas.Infrastructure --startup-project src/Coglatas.Web --configuration Release --no-build
}

run_suite() {
  local database="$1" started="$SECONDS" status=0
  shift
  local connection="Host=127.0.0.1;Port=5432;Database=$database;Username=coglatas_ci;Password=coglatas_ci_password"
  POSTGRES_TEST_CONNECTION_STRING="$connection" ConnectionStrings__DefaultConnection="$connection" \
    dotnet test "$project" --configuration Release --no-build --no-restore --disable-build-servers -m:1 \
      --logger "trx;LogFileName=$database.trx" --results-directory "$reports" "$@" || status=$?
  printf 'Backend execution %s: %ds, exit %d\n' "$database" "$((SECONDS - started))" "$status"
  return "$status"
}

git rev-parse HEAD
docker exec "$container" psql -U coglatas_ci -d postgres -Atc 'show server_version'
for database in control provider architecture remaining; do
  setup_database "trial_$database"
done

run_suite trial_control
parallel_start="$SECONDS"
run_suite trial_provider --filter "$postgres_filter" >"$reports/provider.log" 2>&1 &
provider_pid=$!
run_suite trial_architecture --filter "$architecture_filter" >"$reports/architecture.log" 2>&1 &
architecture_pid=$!
run_suite trial_remaining --filter "$remaining_filter" >"$reports/remaining.log" 2>&1 &
remaining_pid=$!
failed=0
for pid in "$provider_pid" "$architecture_pid" "$remaining_pid"; do
  wait "$pid" || failed=1
done
printf 'Concurrent backend execution: %ds\n' "$((SECONDS - parallel_start))"
for lane in provider architecture remaining; do
  cat "$reports/$lane.log"
done
if (( failed )); then exit 1; fi

for database in control provider architecture remaining; do
  bash scripts/ci/verify-trx-results.sh "$reports/trial_$database.trx" --minimum-total 1
done
python3 -B scripts/ci/reconcile-backend-shard-results.py "$reports/trial_control.trx" \
  "$reports/trial_provider.trx" "$reports/trial_architecture.trx" "$reports/trial_remaining.trx"
