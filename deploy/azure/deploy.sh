#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ $# == 3 && "$(id -u)" == 0 ]]
release="$1"
sha="$2"
digest="$3"
[[ "$sha" =~ ^[0-9a-f]{40}$ && "$digest" =~ ^[0-9a-f]{64}$ ]]
root=/srv/coglatas-aq
config="$root/deploy.env"
[[ "$release" == "$root/releases/$sha."* && -d "$release/source" ]]
[[ -f "$config" && ! -L "$config" && "$(stat -c '%u:%a' "$config")" == 0:600 ]]
[[ "$(cat "$release/source-sha")" == "$sha" ]]
export AQ_RUNTIME_IMAGE="coglatas-main-runtime:$sha"
export AQ_SOURCE_DIR="$release/source"
[[ "$(cat "$release/runtime-image-name")" == "$AQ_RUNTIME_IMAGE" ]]
image_id="$(cat "$release/runtime-image-id")"
[[ "$image_id" =~ ^sha256:[0-9a-f]{64}$ ]]
compose=(docker compose --project-name coglatas-aq --env-file "$config" -f "$AQ_SOURCE_DIR/deploy/azure/compose.yml")
"${compose[@]}" --profile migration config --quiet
validated_config="$("${compose[@]}" --profile migration config --format json | \
  python3 "$AQ_SOURCE_DIR/deploy/azure/validate-config.py" --include-public-surveys)"
read -r host tenant_slug expected_public_surveys <<<"$validated_config"
[[ "$expected_public_surveys" == true || "$expected_public_surveys" == false ]]
printf 'AQ public survey admission configured: %s\n' "$expected_public_surveys"
docker load --input "$release/runtime-image.tar.gz"
[[ "$(docker image inspect "$AQ_RUNTIME_IMAGE" --format '{{.Id}}')" == "$image_id" ]]
[[ "$(docker image inspect "$AQ_RUNTIME_IMAGE" --format '{{.Architecture}}')" == amd64 ]]
rm "$release/runtime-image.tar.gz"
# Fetch prerequisite images before taking the old app offline.
"${compose[@]}" --profile migration pull postgres migrate
# Avoid applying a stale candidate after a newer Main has arrived.
[[ "$(git ls-remote --exit-code https://github.com/Coglatate/Coglatas.git refs/heads/main | cut -f 1)" == "$sha" ]]
existing="$("${compose[@]}" ps -a -q postgres)"
"${compose[@]}" up -d --wait --wait-timeout 180 postgres
# Check the configured tenant against existing data before stopping the app.
# An empty initial schema receives the migration-created default tenant.
bash "$AQ_SOURCE_DIR/deploy/azure/check-tenant.sh" "$tenant_slug" "${compose[@]}"
"${compose[@]}" stop app
# Failure after stopping the old app must not admit traffic to an unverified image.
headers=""
cleanup() {
  status=$?
  if [[ -n "$headers" ]]; then
    rm -f "$headers"
  fi
  if (( status != 0 )); then
    "${compose[@]}" stop app || true
  fi
  exit "$status"
}
trap cleanup EXIT
if [[ -n "$existing" ]]; then
  backup="$(mktemp -d "$root/backups/pre-$sha.XXXXXXXX")"
  "${compose[@]}" exec -T postgres pg_dump -U coglatas -d coglatas -Fc --no-owner >"$backup/database.dump"
  "${compose[@]}" exec -T postgres pg_restore --list <"$backup/database.dump" >/dev/null
  "${compose[@]}" run --no-deps --rm -T --user 0 --entrypoint tar app \
    -czf - -C /app storage/uploads data/protection-keys >"$backup/volumes.tar.gz"
  tar -tzf "$backup/volumes.tar.gz" >/dev/null
fi
# Never start a new app against an unqualified or failed migration.
"${compose[@]}" --profile migration run --rm --no-deps migrate
"${compose[@]}" up -d --no-deps --no-build --wait --wait-timeout 240 app
container_id="$("${compose[@]}" ps -q app)"
[[ -n "$container_id" && "$(docker inspect "$container_id" --format '{{.Image}}')" == "$image_id" ]]
# Verify actual container injection without logging its environment or secrets.
actual_public_surveys="$("${compose[@]}" exec -T app printenv AQ__EnablePublicSurveys)"
[[ "$actual_public_surveys" == "$expected_public_surveys" ]]
printf '%s\n' "$actual_public_surveys" >"$release/public-surveys-setting"
# Check the actual public tunnel, not just the in-container healthcheck.
[[ "$(curl --proto '=https' --fail --silent --show-error --max-time 20 --retry 5 \
  -o /dev/null -w '%{http_code}' "https://$host/health/ready")" == 200 ]]
headers="$(mktemp "$release/csrf-headers.XXXXXXXX")"
[[ "$(curl --proto '=https' --fail --silent --show-error --max-time 20 \
  -D "$headers" -o /dev/null -w '%{http_code}' "https://$host/api/security/csrf-token")" == 200 ]]
grep -qi '^Strict-Transport-Security:' "$headers"
grep -qiE '^Set-Cookie: .*;[[:space:]]*Secure([;[:space:]]|$)' "$headers"
# The source directory stays available for audit and operator inspection.
ln -s "$release" "$release/current-link"
mv -Tf "$release/current-link" "$root/current"
printf '%s %s\n' "$sha" "$digest" >"$release/success"
printf '%s %s\n' "$sha" "$image_id" >"$root/last-success"
