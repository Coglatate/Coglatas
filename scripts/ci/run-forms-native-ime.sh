#!/usr/bin/env bash
set -Eeuo pipefail

if [[ "${1:-}" == --desktop ]]; then
  shift
  [[ "$DISPLAY" =~ ^:[0-9]+$ && -n "${DBUS_SESSION_BUS_ADDRESS:-}" && -s "$XAUTHORITY" ]]
  # Keep the same private US XKB layout when changing IBus engines.
  gsettings set org.freedesktop.ibus.general use-system-keyboard-layout true
  ibus-daemon --single --xim --cache=none >"$HOME/ibus.log" 2>&1 &
  ibus_pid=$!
  trap 'kill "$ibus_pid" 2>/dev/null || true; wait "$ibus_pid" 2>/dev/null || true' EXIT
  /usr/local/bin/coglatas-node scripts/ci/forms-native-ime.mjs "$@"
  exit
fi

[[ $# == 6 && "$EUID" != 0 ]]
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
export HOME="$work/home"
export XDG_CONFIG_HOME="$HOME/config"
export XDG_CACHE_HOME="$HOME/cache"
export XDG_DATA_HOME="$HOME/data"
export XDG_RUNTIME_DIR="$work/runtime"
export PLAYWRIGHT_BROWSERS_PATH=/work/browsers
export GTK_IM_MODULE=ibus
export XMODIFIERS=@im=ibus
export GSETTINGS_BACKEND=keyfile
export LANG=C.UTF-8
install -d -m 700 "$HOME" "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME" "$XDG_DATA_HOME" "$XDG_RUNTIME_DIR"
unset DISPLAY WAYLAND_DISPLAY DBUS_SESSION_BUS_ADDRESS IBUS_ADDRESS

status=0
xvfb-run -a -e "$work/xvfb.log" -s '-screen 0 1280x900x24 -nolisten tcp' \
  dbus-run-session -- bash "$0" --desktop "$@" || status=$?
if [[ "$status" != 0 && ! -f evidence/receipt.json ]]; then
  echo 'The private Xvfb/D-Bus session did not produce an IME receipt.' >&2
fi
exit "$status"
