#!/usr/bin/env bash
set -Eeuo pipefail

readonly DEFAULT_RUNNER_VERSION="2.335.1"
readonly DEFAULT_RUNNER_X64_SHA256="4ef2f25285f0ae4477f1fe1e346db76d2f3ebf03824e2ddd1973a2819bf6c8cf"
readonly DEFAULT_RUNNER_ARM64_SHA256="6d1e85bfd1a506a8b17c1f1b9b57dba458ffed90898799aaa9f599520b0d9207"

usage() {
  cat <<'EOF'
Install additional GitHub Actions runners on the current Linux host.

The existing runner remains in place. By default this script adds three more
runner services, allowing up to four self-hosted jobs to execute concurrently.

Usage:
  sudo RUNNER_TOKEN='<registration-token>' \
    bash ./scripts/ci/install-self-hosted-runner-pool.sh \
    --url https://github.com/Coglatate/Coglatas

Options:
  --url URL               GitHub.com repository or organization URL. Required.
  --token TOKEN           Registration token. Prefer RUNNER_TOKEN instead;
                          a command-line value is visible in this
                          installer's own process arguments.
  --count NUMBER          Additional runners to create. Default: 3.
  --start-index NUMBER    First numeric suffix. Default: 2.
  --name-prefix PREFIX    Runner name prefix. Default: coglatasci.
  --user-prefix PREFIX    Linux account prefix. Default: coglatasrunner.
  --root PATH             Installation root. Default: /opt/coglatas-actions-runners.
  --version VERSION       actions/runner version. Default: 2.335.1.
  --sha256 SHA256         Archive SHA256. Required for non-default versions.
                          May also be supplied through RUNNER_SHA256.
  --labels LABELS         Additional comma-separated labels.
                          Default: coglatasci-pool.
  -h, --help              Show this help.

The default actions/runner release digests are repository-pinned from GitHub's
release metadata. A custom runner version is never downloaded unless its SHA256
is supplied explicitly.

A repository registration token is short-lived. Generate it immediately before
running this script from Settings > Actions > Runners > New self-hosted runner.
EOF
}

repo_url=""
runner_token="${RUNNER_TOKEN:-}"
# Do not leave the token exported to unrelated child processes.
unset RUNNER_TOKEN
runner_count=3
start_index=2
name_prefix="coglatasci"
user_prefix="coglatasrunner"
install_root="/opt/coglatas-actions-runners"
runner_version="$DEFAULT_RUNNER_VERSION"
runner_sha256="${RUNNER_SHA256:-}"
extra_labels="coglatasci-pool"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --url)
      repo_url="${2:-}"
      shift 2
      ;;
    --token)
      runner_token="${2:-}"
      shift 2
      ;;
    --count)
      runner_count="${2:-}"
      shift 2
      ;;
    --start-index)
      start_index="${2:-}"
      shift 2
      ;;
    --name-prefix)
      name_prefix="${2:-}"
      shift 2
      ;;
    --user-prefix)
      user_prefix="${2:-}"
      shift 2
      ;;
    --root)
      install_root="${2:-}"
      shift 2
      ;;
    --version)
      runner_version="${2:-}"
      shift 2
      ;;
    --sha256)
      runner_sha256="${2:-}"
      shift 2
      ;;
    --labels)
      extra_labels="${2:-}"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if [[ $EUID -ne 0 ]]; then
  echo "Run this installer with sudo or as root." >&2
  exit 1
fi

if [[ -z "$repo_url" ]]; then
  echo "--url is required." >&2
  exit 2
fi

case "$repo_url" in
  https://github.com/*)
    ;;
  *)
    echo "--url must use https://github.com/." >&2
    exit 2
    ;;
esac

if [[ -z "$runner_token" ]]; then
  echo "Set RUNNER_TOKEN or provide --token." >&2
  exit 2
fi

if ! [[ "$runner_count" =~ ^[1-9][0-9]*$ ]]; then
  echo "--count must be a positive integer." >&2
  exit 2
fi

if ! [[ "$start_index" =~ ^[1-9][0-9]*$ ]]; then
  echo "--start-index must be a positive integer." >&2
  exit 2
fi

if ! [[ "$runner_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "--version must be a semantic version such as 2.335.1." >&2
  exit 2
fi

for command_name in curl sha256sum tar useradd usermod systemctl runuser sed cmp realpath stat; do
  if ! command -v "$command_name" >/dev/null 2>&1; then
    echo "Required command not found: $command_name" >&2
    exit 1
  fi
done

if ! getent group docker >/dev/null 2>&1; then
  echo "Docker group does not exist. Install Docker before adding the runner pool." >&2
  exit 1
fi

case "$(uname -m)" in
  x86_64|amd64)
    runner_arch="x64"
    ;;
  aarch64|arm64)
    runner_arch="arm64"
    ;;
  *)
    echo "Unsupported architecture: $(uname -m)" >&2
    exit 1
    ;;
esac

if [[ -z "$runner_sha256" ]]; then
  case "${runner_version}:${runner_arch}" in
    "${DEFAULT_RUNNER_VERSION}:x64")
      runner_sha256="$DEFAULT_RUNNER_X64_SHA256"
      ;;
    "${DEFAULT_RUNNER_VERSION}:arm64")
      runner_sha256="$DEFAULT_RUNNER_ARM64_SHA256"
      ;;
    *)
      echo "A custom actions/runner version requires --sha256 or RUNNER_SHA256." >&2
      exit 2
      ;;
  esac
fi

if ! [[ "$runner_sha256" =~ ^[0-9A-Fa-f]{64}$ ]]; then
  echo "Runner archive SHA256 must be exactly 64 hexadecimal characters." >&2
  exit 2
fi
runner_sha256="${runner_sha256,,}"

if ! [[ "$repo_url" =~ ^https://github\.com/[a-zA-Z0-9_-]+(/[a-zA-Z0-9._-]+)?$ &&
        "$name_prefix" =~ ^[a-zA-Z0-9][a-zA-Z0-9._-]*$ &&
        "$user_prefix" =~ ^[a-z_][a-z0-9_-]*$ &&
        "$install_root" =~ ^/[a-zA-Z0-9._/-]+$ &&
        "$(realpath -m "$install_root")" == "$install_root" ]]; then
  echo "Unsupported repository, runner name, account or installation path." >&2
  exit 2
fi

# Reject symlinks and runner-writable ancestors before creating the cache.
require_owned_directory() {
  local dir="$1"
  while [[ "$dir" != / ]]; do
    if [[ -L "$dir" ]] || { [[ -e "$dir" ]] && {
      [[ ! -d "$dir" || "$(stat -c %u "$dir")" != 0 ]] ||
        (( (8#$(stat -c %a "$dir") & 0022) != 0 ))
    }; }; then
      echo "Service and cache directories must be root-controlled." >&2
      exit 1
    fi
    dir="$(dirname "$dir")"
  done
}
require_owned_directory "$install_root/cache"
require_owned_directory /etc/systemd/system

cache_dir="$install_root/cache"
archive_name="actions-runner-linux-${runner_arch}-${runner_version}.tar.gz"
archive_path="$cache_dir/$archive_name"
download_path="$cache_dir/.${archive_name}.download.$$"
download_url="https://github.com/actions/runner/releases/download/v${runner_version}/${archive_name}"

install -d -m 0755 "$cache_dir"
trap 'rm -f "$download_path"' EXIT

if [[ ! -s "$archive_path" ]]; then
  echo "Downloading actions/runner v${runner_version} for ${runner_arch}..."
  effective_url="$(
    curl \
      --fail \
      --silent \
      --show-error \
      --location \
      --proto '=https' \
      --proto-redir '=https' \
      --tlsv1.2 \
      --max-redirs 5 \
      --retry 3 \
      --retry-all-errors \
      --connect-timeout 10 \
      --max-time 600 \
      --write-out '%{url_effective}' \
      --output "$download_path" \
      "$download_url"
  )"
  effective_host="${effective_url#https://}"
  effective_host="${effective_host%%/*}"
  case "$effective_host" in
    github.com|*.githubusercontent.com)
      ;;
    *)
      echo "actions/runner download ended at an untrusted host." >&2
      exit 1
      ;;
  esac
  mv -f "$download_path" "$archive_path"
  chmod 0644 "$archive_path"
fi

if ! printf '%s  %s\n' "$runner_sha256" "$archive_path" | sha256sum --check --strict; then
  echo "actions/runner archive failed the pinned SHA256 check; refusing to extract it." >&2
  rm -f "$archive_path"
  exit 1
fi

trusted_dir="$(mktemp -d "$cache_dir/service.XXXXXXXX")"
trap 'rm -f "$download_path"; rm -rf "$trusted_dir"' EXIT
chmod 0700 "$trusted_dir"
# The archive contains templates under bin/. Configuration generates svc.sh.
tar --extract --gzip --file "$archive_path" --directory "$trusted_dir" \
  --no-anchored bin/systemd.svc.sh.template bin/actions.runner.service.template bin/runsvc.sh

install_runner_unit() {
  local runner_name="$1" runner_user="$2" runner_dir="$3"
  local scope="${repo_url#https://github.com/}"
  local identity="${scope//\//-}.$runner_name"
  local unit="actions.runner.$identity.service"
  local destination="/etc/systemd/system/$unit"
  local description="GitHub Actions Runner ($identity)"
  # Longer names are randomized upstream, so they cannot be reconstructed.
  if (( ${#unit} > 150 )); then
    echo "Runner service name exceeds the deterministic unit-name limit." >&2
    exit 1
  fi
  sed -e "s|{{SvcNameVar}}|$unit|g" -e "s|{{SvcDescription}}|$description|g" \
    "$trusted_dir/bin/systemd.svc.sh.template" > "$trusted_dir/expected-svc.sh"
  printf '%s\n' "$unit" > "$trusted_dir/expected-service"
  local helper
  for helper in svc.sh bin/runsvc.sh; do
    local expected="$trusted_dir/$helper"
    if [[ "$helper" == svc.sh ]]; then expected="$trusted_dir/expected-svc.sh"; fi
    if [[ ! -f "$runner_dir/$helper" || -L "$runner_dir/$helper" ]] ||
       ! runuser -u "$runner_user" -- cmp -s -- "$runner_dir/$helper" - < "$expected"; then
      echo "Unexpected runner helper. Inspect the installation before continuing." >&2
      exit 1
    fi
  done

  if [[ -e "$runner_dir/.service" || -L "$runner_dir/.service" ]]; then
    if [[ -L "$runner_dir/.service" || ! -f "$runner_dir/.service" ]] ||
       ! runuser -u "$runner_user" -- cmp -s -- "$runner_dir/.service" - < "$trusted_dir/expected-service"; then
      echo "Existing service registration differs from the expected runner." >&2
      exit 1
    fi
  else
    runuser -u "$runner_user" -- bash -eC -c 'umask 022; cat > "$1"' bash \
      "$runner_dir/.service" < "$trusted_dir/expected-service"
  fi
  # Only the unprivileged service user ever executes the runner startup script.
  # Never invoke an installer or copy a unit definition from the runner tree.
  if [[ -e "$runner_dir/runsvc.sh" || -L "$runner_dir/runsvc.sh" ]]; then
    if [[ -L "$runner_dir/runsvc.sh" || ! -f "$runner_dir/runsvc.sh" ]] ||
       ! runuser -u "$runner_user" -- cmp -s -- "$runner_dir/runsvc.sh" - < "$trusted_dir/bin/runsvc.sh"; then
      echo "Unexpected existing service launcher." >&2
      exit 1
    fi
  else
    runuser -u "$runner_user" -- bash -eC -c 'umask 022; cat > "$1"; chmod 0755 "$1"' bash \
      "$runner_dir/runsvc.sh" < "$trusted_dir/bin/runsvc.sh"
  fi

  sed -e "s|{{User}}|$runner_user|g" -e "s|{{Description}}|$description|g" \
      -e "s|{{RunnerRoot}}|$runner_dir|g" \
      "$trusted_dir/bin/actions.runner.service.template" > "$trusted_dir/unit"
  if [[ -L "$destination" ]] || { [[ -e "$destination" ]] &&
      ! cmp -s -- "$destination" "$trusted_dir/unit"; }; then
    echo "An unexpected systemd unit already exists." >&2
    exit 1
  fi
  install -m 0644 "$trusted_dir/unit" "$destination"
  systemctl daemon-reload
  systemctl enable -- "$unit"
  systemctl start -- "$unit"
  systemctl status --no-pager -- "$unit"
}

last_index=$((start_index + runner_count - 1))

for index in $(seq "$start_index" "$last_index"); do
  runner_name="${name_prefix}-${index}"
  runner_user="${user_prefix}${index}"
  runner_dir="$install_root/$runner_name"

  echo
  echo "Configuring $runner_name as Linux user $runner_user"

  if ! id "$runner_user" >/dev/null 2>&1; then
    useradd --create-home --shell /bin/bash "$runner_user"
  fi

  if [[ "$(id -u "$runner_user")" == 0 || -L "$runner_dir" ]]; then
    echo "An unprivileged user and a real runner directory are required." >&2
    exit 1
  fi
  usermod --append --groups docker "$runner_user"
  install -d -o "$runner_user" -g "$runner_user" -m 0755 "$runner_dir"

  if [[ ! -x "$runner_dir/config.sh" ]]; then
    runuser -u "$runner_user" -- tar --extract --gzip --file - --directory "$runner_dir" < "$archive_path"
  fi

  if [[ ! -f "$runner_dir/.runner" ]]; then
    # Pass the registration token through the environment of this single
    # command (read by config.sh as ACTIONS_RUNNER_INPUT_TOKEN) instead of
    # argv, because /proc/<pid>/cmdline may be readable by other local users.
    # The process environment is readable only by the owning user and root.
    ACTIONS_RUNNER_INPUT_TOKEN="$runner_token" \
      runuser -u "$runner_user" -- \
      "$runner_dir/config.sh" \
      --unattended \
      --url "$repo_url" \
      --name "$runner_name" \
      --labels "$extra_labels" \
      --work _work \
      --replace
  else
    echo "$runner_name is already configured; preserving its registration."
  fi

  install_runner_unit "$runner_name" "$runner_user" "$runner_dir"
done

cat <<EOF

Runner pool installation completed.

Existing runner: expected to provide one concurrent slot.
Additional runners installed: $runner_count
Expected total concurrent self-hosted jobs: $((runner_count + 1))

All added runners have the default self-hosted/Linux architecture labels plus:
  $extra_labels

Verify them in GitHub:
  Settings > Actions > Runners
EOF
