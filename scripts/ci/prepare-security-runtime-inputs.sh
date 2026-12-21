#!/usr/bin/env bash
set -Eeuo pipefail

source scripts/ci/parallel-lane-lib.sh

case "${1:-}:${2:-}" in
  true:true|true:false|false:true) ;;
  *) echo 'Expected at least one selected preparation input.' >&2; exit 2 ;;
esac

test "$(git rev-parse HEAD)" = "${GITHUB_SHA:?}"
work="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/coglatas-security-prep.XXXXXXXX")"
trap 'rm -rf -- "$work"' EXIT
CI_PARALLEL_LOG_DIR="$work"
image="coglatas-security-runtime:$GITHUB_SHA"

build_runtime_image() {
  local context="$work/context"
  mkdir "$context"
  # The image reads committed sources. Keep its context independent of files
  # written by the OpenAPI verifier and the restored build artifacts.
  git archive --format=tar "$GITHUB_SHA" | tar -xf - -C "$context"
  docker build --file "$context/infra/docker/security-runtime.Dockerfile" --tag "$image" "$context"
}

if [[ "$1" == true ]]; then
  ci_parallel_start security-openapi bash scripts/ci/generate-security-openapi-contract.sh
fi
if [[ "$2" == true ]]; then
  ci_parallel_start security-image build_runtime_image
fi

ci_parallel_wait
if [[ "$2" == true ]]; then
  printf 'COGLATAS_SECURITY_RUNTIME_IMAGE=%s\n' "$image" >> "${GITHUB_ENV:?}"
fi
