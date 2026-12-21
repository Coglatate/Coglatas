#!/usr/bin/env bash
# The two independent test assemblies share read-only prebuilt outputs, not
# result directories. Main also collects coverage for its evidence producers.
set -Eeuo pipefail

coverage_args=()
case "$#:${1:-}" in
  0:) coverage_args=(--collect "XPlat Code Coverage") ;;
  1:--no-coverage) ;;
  *) echo "Usage: $0 [--no-coverage]" >&2; exit 2 ;;
esac

rm -rf artifacts/test-results
mkdir -p artifacts/test-results/backend artifacts/test-results/architecture
common_args=(
  --configuration Release
  --no-build
  --no-restore
  --disable-build-servers
  -m:1
  --verbosity normal
  "${coverage_args[@]}"
)

dotnet test tests/Coglatas.Architecture.Tests/Coglatas.Architecture.Tests.csproj \
  "${common_args[@]}" \
  --logger "trx;LogFileName=architecture-tests.trx" \
  --results-directory artifacts/test-results/architecture &
architecture_pid=$!

dotnet test tests/Coglatas.Tests/Coglatas.Tests.csproj \
  "${common_args[@]}" \
  --logger "trx;LogFileName=backend-tests.trx" \
  --results-directory artifacts/test-results/backend &
backend_pid=$!

trap 'kill "$architecture_pid" "$backend_pid" 2>/dev/null || true; exit 130' INT TERM
architecture_status=0
backend_status=0
wait "$architecture_pid" || architecture_status=$?
wait "$backend_pid" || backend_status=$?
trap - INT TERM
printf 'Architecture test exit: %s; Backend test exit: %s\n' "$architecture_status" "$backend_status"
(( architecture_status == 0 && backend_status == 0 ))
