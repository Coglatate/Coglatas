#!/usr/bin/env bash
set -euo pipefail

SOURCE_DIR="${COGLATAS_SOURCE_DIR:-/srv/coglatas/app}"
DEPLOY_ENV="${COGLATAS_DEPLOY_ENV:-/srv/coglatas/deploy/.env}"
LICENSE_FILE="${SYNCFUSION_LICENSE_FILE:-/srv/coglatas/app/secrets/syncfusion-license.txt}"
COMPOSE_FILE="${SOURCE_DIR}/deploy/sakura/docker-compose.yml"
TRYCLOUDFLARE_COMPOSE_FILE="${SOURCE_DIR}/deploy/sakura/docker-compose.trycloudflare.yml"
GOOGLE_OIDC_COMPOSE_FILE="${SOURCE_DIR}/deploy/sakura/docker-compose.google-oidc.yml"
DP_CERTIFICATE_RENDERER="${SOURCE_DIR}/deploy/common/data-protection-compose.py"
PROCESS_EDGE_MODE="${COGLATAS_EDGE_MODE:-}"
EDGE_MODE=""
EDGE_MODE_SOURCE=""
VALIDATE_ONLY="${COGLATAS_DEPLOY_VALIDATE_ONLY:-false}"

fail() {
  echo "$1" >&2
  exit 1
}

usage() {
  cat <<'EOF'
Usage: deploy.sh [caddy|trycloudflare]

The Sakura edge mode has no implicit default. Configure COGLATAS_EDGE_MODE in the
owner-only deployment environment file (default: /srv/coglatas/deploy/.env), set
it in the invoking process, or pass the mode explicitly as the single positional
argument. Persisting the mode outside the Git worktree prevents unrelated pulls
or deployments from silently switching proxy topology.

Certificate key wrapping is separately opt-in through an owner-only external
manifest referenced by COGLATAS_DP_CERTIFICATE_MANIFEST in the deployment file.
Use COGLATAS_DEPLOY_VALIDATE_ONLY=true to validate the rendered deployment
contract without building or starting containers.
EOF
}

require_owner_only_file() {
  local file="$1"
  local label="$2"
  local mode

  test -s "$file" || fail "${label} is missing or empty."
  mode="$(stat -c '%a' "$file")"
  (( (8#${mode} & 8#077) == 0 )) || fail "${label} must not be readable or writable by group/other users."
}

read_deploy_env_value() {
  local key="$1"
  python3 - "$DEPLOY_ENV" "$key" <<'PY'
import sys

path, target = sys.argv[1:]
value = None
with open(path, encoding="utf-8") as handle:
    for raw in handle:
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, candidate = line.split("=", 1)
        if key.strip() != target:
            continue
        candidate = candidate.strip()
        if len(candidate) >= 2 and candidate[0] == candidate[-1] and candidate[0] in {"'", '"'}:
            candidate = candidate[1:-1]
        value = candidate.strip()

if value is not None:
    print(value)
PY
}

if (( $# > 1 )); then
  usage >&2
  exit 2
fi

case "$VALIDATE_ONLY" in
  true|false|1|0)
    ;;
  *)
    fail "COGLATAS_DEPLOY_VALIDATE_ONLY must be true, false, 1, or 0."
    ;;
esac

require_owner_only_file "$DEPLOY_ENV" "Deployment environment file"
require_owner_only_file "$LICENSE_FILE" "Syncfusion license file"

# Persist the optional secret-mount selection outside the worktree. It does
# not enable Google initiation; the overlay defaults to disabled.
GOOGLE_OIDC_FILE_CONFIG="$(read_deploy_env_value COGLATAS_GOOGLE_OIDC_FILE_CONFIG)"
case "$GOOGLE_OIDC_FILE_CONFIG" in
  ""|false|0) GOOGLE_OIDC_FILE_CONFIG=false ;;
  true|1) GOOGLE_OIDC_FILE_CONFIG=true ;;
  *) fail "COGLATAS_GOOGLE_OIDC_FILE_CONFIG must be true, false, 1, or 0." ;;
esac

# Certificate wrapping is independent of Google initiation. Only the persisted
# operator-owned manifest selects this overlay; ambient environment cannot enable it.
DP_CERTIFICATE_MANIFEST="$(read_deploy_env_value COGLATAS_DP_CERTIFICATE_MANIFEST)"

PERSISTED_EDGE_MODE="$(read_deploy_env_value COGLATAS_EDGE_MODE)"
if (( $# == 1 )); then
  EDGE_MODE="$1"
  EDGE_MODE_SOURCE="command line"
elif [[ -n "$PROCESS_EDGE_MODE" ]]; then
  EDGE_MODE="$PROCESS_EDGE_MODE"
  EDGE_MODE_SOURCE="process environment"
elif [[ -n "$PERSISTED_EDGE_MODE" ]]; then
  EDGE_MODE="$PERSISTED_EDGE_MODE"
  EDGE_MODE_SOURCE="$DEPLOY_ENV"
else
  usage >&2
  fail "Sakura edge mode is not configured. Set COGLATAS_EDGE_MODE=caddy or COGLATAS_EDGE_MODE=trycloudflare in ${DEPLOY_ENV} before deploying."
fi

case "$EDGE_MODE" in
  caddy|trycloudflare)
    ;;
  -h|--help)
    usage
    exit 0
    ;;
  *)
    usage >&2
    fail "Unsupported Sakura edge mode from ${EDGE_MODE_SOURCE}: ${EDGE_MODE}"
    ;;
esac

echo "Using Sakura edge mode: ${EDGE_MODE} (${EDGE_MODE_SOURCE})"

BUNDLED_CADDY_FILE="${SOURCE_DIR}/deploy/sakura/Caddyfile"
CADDY_FILE="${COGLATAS_CADDYFILE:-$(read_deploy_env_value COGLATAS_CADDYFILE)}"
CADDY_FILE="${CADDY_FILE:-$BUNDLED_CADDY_FILE}"

test -f "$COMPOSE_FILE" || fail "Missing tracked Sakura Compose file: ${COMPOSE_FILE}"
if [[ "$EDGE_MODE" == "trycloudflare" ]]; then
  test -f "$TRYCLOUDFLARE_COMPOSE_FILE" || fail "Missing tracked TryCloudflare Compose overlay: ${TRYCLOUDFLARE_COMPOSE_FILE}"
else
  test -f "$CADDY_FILE" || fail "Missing Caddyfile: ${CADDY_FILE}"
fi

test -d "${SOURCE_DIR}/.git" || test -f "${SOURCE_DIR}/.git" || fail "Source directory is not a Git worktree."
if [[ "$VALIDATE_ONLY" != "true" && "$VALIDATE_ONLY" != "1" ]]; then
  test -z "$(git -C "$SOURCE_DIR" status --porcelain)" || fail "Source worktree is not clean; deploy from a separate clean worktree."
fi

export COGLATAS_SOURCE_DIR="$SOURCE_DIR"
export COGLATAS_CADDYFILE="$CADDY_FILE"
export SYNCFUSION_LICENSE_FILE="$LICENSE_FILE"

compose=(docker compose --env-file "$DEPLOY_ENV" --project-name deploy -f "$COMPOSE_FILE")
if [[ "$EDGE_MODE" == "trycloudflare" ]]; then
  compose+=(-f "$TRYCLOUDFLARE_COMPOSE_FILE")
fi
if [[ "$GOOGLE_OIDC_FILE_CONFIG" == "true" ]]; then
  test -f "$GOOGLE_OIDC_COMPOSE_FILE" || fail "Missing tracked Google OIDC Compose overlay."
  compose+=(-f "$GOOGLE_OIDC_COMPOSE_FILE")
fi

dp_certificate_args=(--service web --source-root "$SOURCE_DIR")
if [[ -n "$DP_CERTIFICATE_MANIFEST" ]]; then
  dp_certificate_args+=(--manifest "$DP_CERTIFICATE_MANIFEST")
  dp_certificate_overlay="$(mktemp)"
  trap 'rm -f "$dp_certificate_overlay"' EXIT
  python3 "$DP_CERTIFICATE_RENDERER" "${dp_certificate_args[@]}" > "$dp_certificate_overlay"
  compose+=(-f "$dp_certificate_overlay")
fi

validate_rendered_contract() {
  local rendered
  rendered="$(mktemp)"
  trap 'rm -f "$rendered"' RETURN

  "${compose[@]}" config --format json > "$rendered"
  python3 "$DP_CERTIFICATE_RENDERER" "${dp_certificate_args[@]}" --rendered "$rendered"

  python3 - "$EDGE_MODE" "$rendered" "$BUNDLED_CADDY_FILE" "$CADDY_FILE" "$GOOGLE_OIDC_FILE_CONFIG" "$SOURCE_DIR" <<'PY'
import json
from pathlib import Path
import stat
import re
import sys

mode, path, bundled_caddyfile, caddyfile, oidc_file_config, source_dir = sys.argv[1:]
with open(path, encoding="utf-8") as handle:
    config = json.load(handle)

services = config["services"]
web = services["web"]
env = web.get("environment", {})

# Validate only the file reference and deployment boundaries, never its bytes.
secret_name = "coglatas_google_oidc_client_secret"
file_key = "Authentication__Google__ClientSecretFile"
value_key = "Authentication__Google__ClientSecret"
if value_key in env:
    raise SystemExit("Google OIDC: raw client secret must not be in rendered environment")
if oidc_file_config == "true":
    if env.get(file_key) != "/run/secrets/" + secret_name:
        raise SystemExit("Google OIDC: expected dedicated runtime secret file")
    if env.get("Authentication__Google__Enabled") not in ("true", "false"):
        raise SystemExit("Google OIDC: enabled must be true or false")
    mounts = web.get("secrets", [])
    secret_mounts = [m for m in mounts if m.get("source") == secret_name]
    # Compose may render the same default destination as a basename or an
    # absolute path. Accept only these two equivalent destinations.
    if (len(secret_mounts) != 1 or
            secret_mounts[0].get("target") not in (secret_name, "/run/secrets/" + secret_name)):
        raise SystemExit("Google OIDC: expected exactly one dedicated secret mount at the configured destination")
    source = config.get("secrets", {}).get(secret_name, {}).get("file", "")
    try:
        file = Path(source)
        if (not file.is_absolute() or file.is_symlink() or not file.is_file()
                or file.resolve().is_relative_to(Path(source_dir).resolve())
                or stat.S_IMODE(file.stat().st_mode) & 0o077):
            raise ValueError()
    except (OSError, ValueError):
        raise SystemExit("Google OIDC: use an owner-only regular secret file outside the source tree") from None
    if any(
        any(m.get("source") == secret_name for m in service.get("secrets", []))
        for name, service in services.items() if name != "web"
    ):
        raise SystemExit("Google OIDC: secret mount must be limited to the web service")
else:
    if file_key in env or "Authentication__Google__Enabled" in env:
        raise SystemExit("Google OIDC: unexpected configuration outside explicit overlay")

required = {
    "Security__RequireHttps": "true",
    "Security__EnableHsts": "true",
    "Security__CookieSecurePolicy": "Always",
    "ReverseProxy__TrustForwardedHeaders": "true",
}
for key, expected in required.items():
    actual = env.get(key)
    if actual != expected:
        raise SystemExit(f"{mode}: expected {key}={expected!r}, got {actual!r}")

if not env.get("ReverseProxy__TrustedNetworks__0"):
    raise SystemExit(f"{mode}: trusted proxy network must be explicit")

symmetry = env.get("ReverseProxy__RequireHeaderSymmetry")
if mode == "caddy":
    if symmetry != "true":
        raise SystemExit(f"caddy: forwarded-header symmetry must remain enabled, got {symmetry!r}")
    if "caddy" not in services:
        raise SystemExit("caddy: bundled Caddy service must be present")
    if Path(caddyfile).resolve() == Path(bundled_caddyfile).resolve():
        caddy = services["caddy"]
        host = caddy.get("environment", {}).get("COGLATAS_PUBLIC_HOST", "")
        label = r"[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?"
        if not re.fullmatch(rf"(?:{label}\.)+{label}", host) or host.lower().endswith(".localhost"):
            raise SystemExit("caddy: set COGLATAS_PUBLIC_HOST to the public DNS hostname (no scheme or port)")
        if not any(
            port["target"] == 443 and str(port.get("published")) == "443"
            for port in caddy.get("ports", [])
        ):
            raise SystemExit("caddy: the bundled Caddyfile requires HTTPS_PORT=443 for automatic redirects")
else:
    if symmetry != "false":
        raise SystemExit(f"trycloudflare: forwarded-header symmetry must be disabled, got {symmetry!r}")
    if "caddy" in services:
        raise SystemExit("trycloudflare: bundled Caddy must be disabled unless its profile is explicitly requested")

    origin_ports = [
        port for port in web.get("ports", [])
        if int(port.get("target", -1)) == 8080
    ]
    if not origin_ports:
        raise SystemExit("trycloudflare: web:8080 must be published to the loopback origin")
    if any(port.get("host_ip") != "127.0.0.1" for port in origin_ports):
        raise SystemExit(f"trycloudflare: origin must be loopback-only, got {origin_ports!r}")
PY
}

validate_rendered_contract

if [[ "$VALIDATE_ONLY" == "true" || "$VALIDATE_ONLY" == "1" ]]; then
  echo "Sakura ${EDGE_MODE} deployment contract is valid."
  exit 0
fi

"${compose[@]}" build web
"${compose[@]}" up -d postgres
"${compose[@]}" run --rm migrate

if [[ "$EDGE_MODE" == "trycloudflare" ]]; then
  # A previous Caddy-mode deployment can leave the project Caddy container
  # running. Stop/remove only that Compose service before exposing the
  # loopback-only Quick Tunnel origin.
  "${compose[@]}" --profile caddy stop caddy >/dev/null 2>&1 || true
  "${compose[@]}" --profile caddy rm -f caddy >/dev/null 2>&1 || true
  "${compose[@]}" up -d --no-build web
else
  "${compose[@]}" up -d --no-build web caddy
fi

"${compose[@]}" ps

check_ready() {
  "${compose[@]}" exec -T web curl --fail --silent --show-error \
    -H 'X-Forwarded-Proto: https' \
    -H 'X-Forwarded-Host: localhost' \
    http://localhost:8080/health/ready >/dev/null
}

check_trycloudflare_security_probe() {
  local headers
  headers="$(
    "${compose[@]}" exec -T web curl --fail --silent --show-error \
      -D - -o /dev/null \
      -H 'X-Forwarded-For: 198.51.100.42, 203.0.113.20' \
      -H 'X-Forwarded-Proto: https' \
      -H 'X-Forwarded-Host: portal.example.com' \
      http://localhost:8080/api/security/csrf-token
  )" || return 1

  grep -qi '^Strict-Transport-Security:' <<<"$headers" || return 1
  grep -qiE '^Set-Cookie: .*secure' <<<"$headers" || return 1
}

for attempt in $(seq 1 30); do
  if check_ready; then
    if [[ "$EDGE_MODE" != "trycloudflare" ]] || check_trycloudflare_security_probe; then
      echo "Sakura VPS deployment is ready in ${EDGE_MODE} mode."
      exit 0
    fi
  fi
  sleep 2
done

"${compose[@]}" logs --tail=200 web
fail "Sakura VPS readiness/security checks did not succeed."
