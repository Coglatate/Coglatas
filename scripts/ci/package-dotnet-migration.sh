#!/usr/bin/env bash
set -Eeuo pipefail

output="${1:?migration artifact output directory is required}"
expected="$(git rev-parse HEAD)"
[[ "$expected" =~ ^[0-9a-f]{40}$ ]]
[[ "$(tr -d '\r\n' < artifacts/ci/dotnet-build-sha)" == "$expected" ]]
# Preserve the already-built Web/Infrastructure graph for EF --no-build.
# No package, RID, compiled bytes or full SEC-ARCH archive changes.
for required in src/Coglatas.Web/bin/Release/net11.0/Coglatas.Web.dll \
  src/Coglatas.Web/bin/Release/net11.0/Coglatas.Web.deps.json \
  src/Coglatas.Web/bin/Release/net11.0/Coglatas.Web.runtimeconfig.json \
  src/Coglatas.Infrastructure/bin/Release/net11.0/Coglatas.Infrastructure.dll \
  src/Coglatas.Web/obj/project.assets.json src/Coglatas.Infrastructure/obj/project.assets.json; do
  test -s "$required"
done
mapfile -d '' build_dirs < <(find src -type d \
  \( -path '*/bin/Release' -o -name obj \) -prune -print0)
test "${#build_dirs[@]}" -gt 0
mkdir -p "$output"
printf '%s\n' "$expected" > "$output/source-sha"
printf 'source-projects-v1\n' > "$output/dotnet-build-scope"
tar -cf "$output/dotnet-migration-build.tar" artifacts/ci/dotnet-build-sha "${build_dirs[@]}"
du -h "$output/dotnet-migration-build.tar"
