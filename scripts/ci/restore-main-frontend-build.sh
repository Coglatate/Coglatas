#!/usr/bin/env bash
set -Eeuo pipefail

artifact_root="${1:?artifact directory is required}"
expected_sha="${2:?expected source SHA is required}"
repo_root="${3:-$PWD}"

source_sha_file="$artifact_root/source-sha"
frontend_archive="$artifact_root/frontend-build-artifacts.tar"

for required in "$source_sha_file" "$frontend_archive"; do
  [[ -f "$required" ]] || {
    echo "Main frontend artifact is missing: $required" >&2
    exit 1
  }
done

source_sha="$(tr -d '\r\n' < "$source_sha_file")"
[[ "$source_sha" == "$expected_sha" ]] || {
  echo "Main frontend artifact SHA $source_sha does not match expected revision $expected_sha." >&2
  exit 1
}

stamp_member="artifacts/ci/frontend-build-sha"
if ! archive_stamp="$(tar --occurrence=1 -xOf "$frontend_archive" "$stamp_member" | tr -d '\r\n')"; then
  echo "Redistributed frontend archive is missing its SHA stamp." >&2
  exit 1
fi
if [[ "$archive_stamp" != "$expected_sha" ]]; then
  echo "Redistributed frontend archive SHA does not match expected revision." >&2
  exit 1
fi

required_outputs=(
  frontend/dist/coglatas-web/index.html
  frontend/dist/coglatas-web/angular-app.marker
  frontend/storybook-static/index.html
)
if ! tar --occurrence=1 -tf "$frontend_archive" "${required_outputs[@]}" >/dev/null; then
  echo "Redistributed frontend archive is missing required outputs." >&2
  exit 1
fi

tar -xf "$frontend_archive" -C "$repo_root"

stamp="$repo_root/$stamp_member"
[[ -f "$stamp" ]] || {
  echo "Redistributed frontend artifact is missing its SHA stamp." >&2
  exit 1
}
actual="$(tr -d '\r\n' < "$stamp")"
[[ "$actual" == "$expected_sha" ]] || {
  echo "Redistributed frontend artifact SHA $actual does not match expected revision $expected_sha." >&2
  exit 1
}

for output in "${required_outputs[@]}"; do
  test -f "$repo_root/$output"
done

echo "Restored trusted main frontend build for $expected_sha"
