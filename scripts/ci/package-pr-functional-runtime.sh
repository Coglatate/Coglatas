#!/usr/bin/env bash
set -Eeuo pipefail

inputs="${1:?same-run producer artifact directory is required}"
output="${2:?runtime artifact output directory is required}"
expected="$(git rev-parse HEAD)"
[[ "$expected" == "$GITHUB_SHA" ]]
mkdir -p "$output" artifacts/main-runtime/publish artifacts/main-runtime/frontend
[[ "$(tr -d '\r\n' < "$inputs/source-sha")" == "$expected" ]]
[[ "$(cat "$inputs/dotnet-build-scope")" == source-projects-v1 ]]
tar -xf "$inputs/dotnet-migration-build.tar" -C "$GITHUB_WORKSPACE"
tar -xf "$inputs/frontend-build-artifacts.tar" -C "$GITHUB_WORKSPACE"
for stamp in artifacts/ci/dotnet-build-sha artifacts/ci/frontend-build-sha; do
  [[ "$(tr -d '\r\n' < "$stamp")" == "$expected" ]]
done
test -s frontend/dist/coglatas-web/index.html
test -s frontend/dist/coglatas-web/angular-app.marker
dotnet restore src/Coglatas.Web/Coglatas.Web.csproj --verbosity minimal
dotnet publish src/Coglatas.Web/Coglatas.Web.csproj --configuration Release \
  --no-build --no-restore --output artifacts/main-runtime/publish
cp -a frontend/dist/coglatas-web/. artifacts/main-runtime/frontend/
# Exercise real runtime assembly with owner-only files and directories, as on
# a deployment host with umask 077. Preserve the owner executable bits.
chmod -R go-rwx artifacts/main-runtime/publish artifacts/main-runtime/frontend

# Public PRs use the existing secret-free PR frontend product. Licensed release
# distribution remains independently validated by Main's protected producer.
image="coglatas-pr-functional:$expected"
# Prefer Canonical for signed indexes and the HTTPS mirror for hash-verified packages.
docker build --build-arg PR_FUNCTIONAL_APT_FALLBACK=1 \
  --file infra/docker/runtime-prebuilt.Dockerfile --tag "$image" .
printf '%s\n' "$expected" > "$output/source-sha"
printf '%s\n' "${PR_HEAD_SHA:?PR head provenance is required}" > "$output/pr-head-sha"
printf '%s\n' "$image" > "$output/runtime-image-name"
docker image inspect --format '{{.Id}}' "$image" > "$output/runtime-image-id"
cp artifacts/ci/dotnet-build-sha "$output/dotnet-build-sha"
cp "$inputs/dotnet-build-scope" "$output/dotnet-build-scope"
docker save "$image" | gzip -6 > "$output/runtime-image.tar.gz"
ls -lh "$output"
