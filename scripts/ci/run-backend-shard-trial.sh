#!/usr/bin/env bash
set -Eeuo pipefail

container="${POSTGRES_CONTAINER:?The workflow must supply its disposable PostgreSQL service container.}"
case "${BACKEND_TRIAL_LANE:?}" in
  control) selection=() ;;
  provider) selection=(--filter 'FullyQualifiedName~Coglatas.Tests.PostgreSql.') ;;
  architecture) selection=(--filter 'FullyQualifiedName~Coglatas.Tests.SecurityArchitecture.') ;;
  remaining) selection=(--filter 'FullyQualifiedName!~Coglatas.Tests.PostgreSql.&FullyQualifiedName!~Coglatas.Tests.SecurityArchitecture.') ;;
  *) echo 'Unknown backend trial lane.' >&2; exit 2 ;;
esac

test "$(git rev-parse HEAD)" = "$GITHUB_SHA"
export POSTGRES_TEST_CONNECTION_STRING='Host=127.0.0.1;Port=5432;Database=coglatas_ci;Username=coglatas_ci;Password=coglatas_ci_password'
if [[ "${1:-}" == --list-tests ]]; then
  exec dotnet test tests/Coglatas.Tests/Coglatas.Tests.csproj --configuration Release --no-build --no-restore \
    --disable-build-servers -m:1 --list-tests "${selection[@]}"
fi
reports="${RUNNER_TEMP:?}/backend-shard-receipt"
mkdir "$reports"
docker exec "$container" psql -U coglatas_ci -d coglatas_ci -Atc 'show server_version'
export ConnectionStrings__DefaultConnection="$POSTGRES_TEST_CONNECTION_STRING"
dotnet ef database update --project src/Coglatas.Infrastructure --startup-project src/Coglatas.Web --configuration Release --no-build

coverage=()
if [[ "${BACKEND_TRIAL_COVERAGE:-false}" == true ]]; then
  coverage=(--collect 'XPlat Code Coverage;Format=opencover')
fi

started="$SECONDS"
status=0
dotnet test tests/Coglatas.Tests/Coglatas.Tests.csproj --configuration Release --no-build --no-restore --disable-build-servers -m:1 \
  --logger 'trx;LogFileName=results.trx' --results-directory "$reports" "${selection[@]}" "${coverage[@]}" || status=$?
printf 'Backend execution %s: %ds, exit %d\n' "$BACKEND_TRIAL_LANE" "$((SECONDS - started))" "$status"
if (( status != 0 )); then exit "$status"; fi
bash scripts/ci/verify-trx-results.sh "$reports/results.trx" --minimum-total 1
python3 -B scripts/ci/reconcile-backend-shard-results.py --emit-receipt "$BACKEND_TRIAL_LANE" "$reports/results.trx" \
  >"$reports/receipt.json"

if (( ${#coverage[@]} > 0 )); then
  python3 -B scripts/ci/backend-native-coverage.py capture "$reports" "$RUNNER_TEMP/backend-native-coverage"
fi
