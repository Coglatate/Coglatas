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
  --runtime-only) ;;
  -*) echo "Unknown artifact restore mode: $mode" >&2; exit 1 ;;
  *) [[ -d "$mode" ]] || { echo "Missing split .NET artifact directory." >&2; exit 1; } ;;
esac

source_sha_file="$artifact_root/source-sha"
image_name_file="$artifact_root/runtime-image-name"
image_id_file="$artifact_root/runtime-image-id"
image_archive="$artifact_root/runtime-image.tar.gz"
dotnet_root="$artifact_root"
if [[ "$mode" != full && "$mode" != --image-only && "$mode" != --runtime-only ]]; then
  dotnet_root="$mode"
fi
runtime_only=false
if [[ "$mode" == --runtime-only ]]; then
  runtime_only=true
  dotnet_root="$artifact_root"
fi
split_stamp="$artifact_root/dotnet-build-sha"
scope_file="$artifact_root/dotnet-build-scope"
migration_scope=false
if [[ -e "$scope_file" ]]; then
  [[ -f "$scope_file" && "$(cat "$scope_file")" == source-projects-v1 && -f "$split_stamp" ]] || {
    echo "Unsupported or incomplete runtime .NET build scope." >&2
    exit 1
  }
  migration_scope=true
fi
dotnet_archive="$artifact_root/dotnet-release-build.tar"
restored_dotnet=true

for required in "$source_sha_file" "$image_name_file" "$image_id_file" "$image_archive"; do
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

if [[ "$mode" == --image-only ]]; then
  dotnet_sha_file="$split_stamp"
else
  dotnet_sha_file="$repo_root/artifacts/ci/dotnet-build-sha"
  if [[ -f "$split_stamp" ]]; then
    [[ "$(tr -d '\r\n' < "$split_stamp")" == "$expected_sha" ]] || {
      echo "Runtime producer .NET stamp does not match expected revision." >&2
      exit 1
    }
    if [[ "$runtime_only" == true ]]; then
      mkdir -p "$repo_root/artifacts/ci"
      cp "$split_stamp" "$dotnet_sha_file"
      restored_dotnet=false
    else
      [[ -f "$dotnet_root/source-sha" && "$(tr -d '\r\n' < "$dotnet_root/source-sha")" == "$expected_sha" ]] || {
        echo "Split .NET artifact source revision does not match expected revision." >&2
        exit 1
      }
      if [[ "$migration_scope" == true ]]; then
        [[ -f "$dotnet_root/dotnet-build-scope" && "$(cat "$dotnet_root/dotnet-build-scope")" == source-projects-v1 ]] || {
          echo "Split migration artifact scope differs from runtime producer." >&2
          exit 1
        }
        dotnet_archive="$dotnet_root/dotnet-migration-build.tar"
      else
        dotnet_archive="$dotnet_root/dotnet-release-build.tar"
      fi
    fi
  fi
  if [[ "$restored_dotnet" == true ]]; then
    [[ -s "$dotnet_archive" ]] || {
      echo "Main build artifact is missing: $dotnet_archive" >&2
      exit 1
    }
    migration_required=(
      src/Coglatas.Web/bin/Release/net11.0/Coglatas.Web.dll
      src/Coglatas.Web/bin/Release/net11.0/Coglatas.Web.deps.json
      src/Coglatas.Web/bin/Release/net11.0/Coglatas.Web.runtimeconfig.json
      src/Coglatas.Infrastructure/bin/Release/net11.0/Coglatas.Infrastructure.dll
      src/Coglatas.Web/obj/project.assets.json
      src/Coglatas.Infrastructure/obj/project.assets.json
    )
    # Require the bundle itself to supply the migration files even in a warm checkout.
    if [[ "$migration_scope" == true ]]; then
      migration_members="$(tar -tf "$dotnet_archive")"
      for required in "${migration_required[@]}"; do
        if ! grep -Fxq -- "$required" <<< "$migration_members"; then
          echo "Migration artifact is missing required archive members." >&2
          exit 1
        fi
      done
    fi
    # Remove a stale stamp so an incomplete archive cannot inherit a previous restore.
    rm -f "$dotnet_sha_file"
    tar -xf "$dotnet_archive" -C "$repo_root"
    if [[ "$migration_scope" == true ]]; then
      for required in "${migration_required[@]}"; do
        [[ -s "$repo_root/$required" ]] || { echo "Migration output is missing: $required" >&2; exit 1; }
      done
    fi
  fi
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
    if [[ "$mode" != --image-only ]]; then
      printf 'COGLATAS_REUSE_PREBUILT_DOTNET_STAMP=%s\n' "$(realpath "$dotnet_sha_file")"
      printf 'COGLATAS_REUSE_PREBUILT_DOTNET_BUILD=%s\n' "$restored_dotnet"
    fi
  } >> "$GITHUB_ENV"
else
  printf 'Loaded main runtime image: %s\n' "$image_name"
fi
