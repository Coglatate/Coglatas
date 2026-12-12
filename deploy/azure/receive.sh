#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ $# == 5 && "$(id -u)" == 0 ]]
account="$1"
container="$2"
blob="$3"
digest="$4"
sha="$5"
[[ "$account" =~ ^[a-z0-9]{3,24}$ && "$container" =~ ^[a-z0-9-]{3,63}$ ]]
[[ "$sha" =~ ^[0-9a-f]{40}$ && "$digest" =~ ^[0-9a-f]{64}$ ]]
[[ "$blob" =~ ^aq/$sha/[0-9]+-[0-9]+\.tar$ ]]
root=/srv/coglatas-aq
install -d -m 700 "$root" "$root/releases" "$root/backups"
exec 9>"$root/deploy.lock"
flock -n 9 || { echo "Another AQ deployment is active." >&2; exit 1; }
release="$(mktemp -d "$root/releases/$sha.XXXXXXXX")"
export AZURE_CONFIG_DIR
AZURE_CONFIG_DIR="$(mktemp -d)"
trap 'rm -rf -- "$AZURE_CONFIG_DIR"' EXIT
# Keep potentially sensitive runtime/migration output on the root-only VM.
if ! bash -euo pipefail -c '
  account="$1"; container="$2"; blob="$3"; digest="$4"; sha="$5"; release="$6"
  az login --identity --allow-no-subscriptions --only-show-errors --output none
  az storage blob download --auth-mode login --account-name "$account" \
    --container-name "$container" --name "$blob" --file "$release/bundle.tar" \
    --only-show-errors --output none
  printf '%s  %s\n' "$digest" "$release/bundle.tar" | sha256sum --check --status
  tar -xf "$release/bundle.tar" -C "$release"
  [[ "$(cat "$release/source-sha")" == "$sha" ]]
  mkdir "$release/source"
  tar -xzf "$release/source.tar.gz" -C "$release/source"
  rm "$release/bundle.tar" "$release/source.tar.gz"
  # Use an explicit Bash process so its errexit semantics are not suppressed
  # by the outer error-reporting conditional.
  bash "$release/source/deploy/azure/deploy.sh" "$release" "$sha" "$digest"
' bash "$account" "$container" "$blob" "$digest" "$sha" "$release" >"$release/receive.log" 2>&1; then
  echo "AQ deployment failed. Inspect the root-only release log on the VM." >&2
  exit 1
fi
# The deploy script writes the receipt only after all runtime checks pass.
[[ "$(cat "$release/success")" == "$sha $digest" ]]
printf 'AQ_DEPLOY_OK %s %s\n' "$sha" "$digest"
