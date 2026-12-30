#!/usr/bin/env bash
set -Eeuo pipefail

artifact_root="${1:?artifact directory is required}"
expected_sha="${2:?expected source SHA is required}"
repo_root="${3:-$PWD}"
mode="${4:-full}"
case "$mode" in
  full) ;;
  --image-only)
    [[ "${GITHUB_EVENT_NAME:-}" == push && "${GITHUB_REF:-}" == refs/heads/main ]] || {
      echo "Image-only restore is restricted to Main push consumers." >&2
      exit 1
    }
    ;;
  --actor-image-only)
    [[ "${GITHUB_EVENT_NAME:-}" == merge_group &&
       "${GITHUB_REF:-}" == refs/heads/gh-readonly-queue/main/* &&
       "${GITHUB_JOB:-}" == actor-replacement ]] || {
      echo "Actor image-only restore is restricted to the Main merge-queue actor job." >&2
      exit 1
    }
    ;;
  *) echo "Unknown artifact restore mode: $mode" >&2; exit 1 ;;
esac

source_sha_file="$artifact_root/source-sha"
image_name_file="$artifact_root/runtime-image-name"
image_id_file="$artifact_root/runtime-image-id"
image_archive="$artifact_root/runtime-image.tar.gz"
dotnet_archive="$artifact_root/dotnet-release-build.tar"

if [[ "$mode" == full ]]; then
  dotnet_input="$dotnet_archive"
else
  dotnet_input="$artifact_root/dotnet-build-sha"
fi

for required in "$source_sha_file" "$image_name_file" "$image_id_file" "$image_archive" "$dotnet_input"; do
  [[ -f "$required" ]] || {
    echo "Main build artifact is missing: $required" >&2
    exit 1
  }
done

source_sha="$(tr -d '\r\n' < "$source_sha_file")"
if [[ "$source_sha" != "$expected_sha" ]]; then
  echo "Main build artifact SHA $source_sha does not match expected revision $expected_sha." >&2
  exit 1
fi

if [[ "$mode" == full ]]; then
  tar -xf "$dotnet_archive" -C "$repo_root"
  dotnet_sha_file="$repo_root/artifacts/ci/dotnet-build-sha"
else
  # This is the actual stamp extracted from the producer tar by the trusted
  # assembler, not a synthetic stamp derived from the caller SHA.
  dotnet_sha_file="$dotnet_input"
  if [[ "$mode" == --actor-image-only ]]; then
    [[ ! -L "$dotnet_sha_file" && ! -L "$repo_root/artifacts" && ! -L "$repo_root/artifacts/ci" &&
       ! -e "$repo_root/artifacts/ci/dotnet-build-sha" && ! -L "$repo_root/artifacts/ci/dotnet-build-sha" ]] || {
      echo "Actor build-stamp paths are not isolated." >&2
      exit 1
    }
  fi
  mkdir -p "$repo_root/artifacts/ci"
fi
[[ -f "$dotnet_sha_file" ]] || {
  echo "Redistributed .NET artifact is missing its SHA stamp." >&2
  exit 1
}
dotnet_sha="$(tr -d '\r\n' < "$dotnet_sha_file")"
if [[ "$dotnet_sha" != "$expected_sha" ]]; then
  echo "Redistributed .NET artifact SHA $dotnet_sha does not match expected revision $expected_sha." >&2
  exit 1
fi
if [[ "$mode" == --actor-image-only ]]; then
  cp -- "$dotnet_sha_file" "$repo_root/artifacts/ci/dotnet-build-sha"
  dotnet_sha_file="$repo_root/artifacts/ci/dotnet-build-sha"
fi

image_name="$(tr -d '\r\n' < "$image_name_file")"
image_id="$(tr -d '\r\n' < "$image_id_file")"
expected_image_name="coglatas-main-runtime:$expected_sha"
if [[ "${GITHUB_EVENT_NAME:-}" == pull_request || "${GITHUB_EVENT_NAME:-}" == merge_group ]]; then
  expected_image_name="coglatas-pr-functional:$expected_sha"
fi
[[ "$image_name" == "$expected_image_name" ]] || {
  echo "Main runtime image name does not match the expected revision." >&2
  exit 1
}
[[ "$image_id" =~ ^sha256:[0-9a-f]{64}$ ]] || {
  echo "Main runtime image identity is invalid." >&2
  exit 1
}
gzip -dc "$image_archive" | docker load >/dev/null
actual_image_id="$(docker image inspect --format '{{.Id}}' "$image_name")"
binding_file=""
image_archive="$(realpath "$image_archive")"
if [[ "$actual_image_id" != "$image_id" ]]; then
  binding_file="$(realpath "$repo_root")/artifacts/ci/runtime-image-binding.json"
  python3 "$(dirname "${BASH_SOURCE[0]}")/runtime_image_identity.py" restore \
    --archive "$image_archive" --source-sha "$expected_sha" --image-name "$image_name" \
    --producer-id "$image_id" --engine-id "$actual_image_id" --binding "$binding_file" \
    --dotnet-stamp "$(realpath "$dotnet_sha_file")" || {
    echo "Loaded Main runtime image does not match its producer identity." >&2
    exit 1
  }
fi

if [[ -n "${GITHUB_ENV:-}" ]]; then
  {
    printf 'COGLATAS_APP_IMAGE=%s\n' "$image_name"
    printf 'COGLATAS_REUSE_PREBUILT_APP_IMAGE=1\n'
    printf 'COGLATAS_REUSE_PREBUILT_APP_IMAGE_ID=%s\n' "$image_id"
    printf 'COGLATAS_REUSE_PREBUILT_APP_ENGINE_ID=%s\n' "$actual_image_id"
    printf 'COGLATAS_REUSE_PREBUILT_APP_IMAGE_BINDING=%s\n' "$binding_file"
    printf 'COGLATAS_REUSE_PREBUILT_APP_IMAGE_ARCHIVE=%s\n' "$image_archive"
    printf 'COGLATAS_REUSE_PREBUILT_APP_SOURCE_SHA=%s\n' "$expected_sha"
    if [[ "$mode" == full ]]; then
      printf 'COGLATAS_REUSE_PREBUILT_DOTNET_STAMP=%s\n' "$(realpath "$dotnet_sha_file")"
      printf 'COGLATAS_REUSE_PREBUILT_DOTNET_BUILD=true\n'
    elif [[ "$mode" == --actor-image-only ]]; then
      printf 'COGLATAS_REUSE_PREBUILT_DOTNET_STAMP=%s\n' "$(realpath "$dotnet_sha_file")"
    fi
  } >> "$GITHUB_ENV"
else
  printf 'Loaded main runtime image: %s\n' "$image_name"
fi
