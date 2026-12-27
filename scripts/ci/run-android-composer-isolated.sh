#!/usr/bin/env bash
set -euo pipefail

scratch=$1
product=$2
host_namespace=$3
index_sha=$4
stage=guest-network
serial=emulator-5554
port=4173
host_pid=
emulator_pid=
isolated=false
adb_started=false
emulator_started=false
emulator_booted=false
guest_account_free=false
hardware_keyboard_disabled=false
chrome_checked=false
ime_checked=false
chrome=
ime=
ime_version=
android_fingerprint=
launch_status=unavailable
launch_chrome_activity=null
printf 'null\n' > "$scratch/composer-browser.json"
cleanup() {
  local result=$?
  trap - EXIT
  set +e
  if [[ "$emulator_started" == true ]]; then timeout 8 adb -s "$serial" emu kill >/dev/null 2>&1; fi
  if [[ -n "$emulator_pid" ]]; then kill "$emulator_pid" 2>/dev/null; wait "$emulator_pid" 2>/dev/null; fi
  if [[ "$adb_started" == true ]]; then timeout 8 adb kill-server >/dev/null 2>&1; fi
  if [[ -n "$host_pid" ]]; then kill "$host_pid" 2>/dev/null; wait "$host_pid" 2>/dev/null; fi
  local released=false
  if [[ "$isolated" == true ]] && [[ -z "$(ss -H -ltn)" ]]; then released=true; fi
  if [[ "$result" == 0 && "$released" != true ]]; then result=1; stage=runtime-cleanup; fi
  jq -n --arg stage "$stage" --argjson exitCode "$result" --argjson isolated "$isolated" \
    --argjson portsReleased "$released" --argjson adbStarted "$adb_started" --argjson emulatorStarted "$emulator_started" \
    --argjson emulatorBooted "$emulator_booted" --argjson guestAccountFree "$guest_account_free" \
    --argjson hardwareKeyboardDisabled "$hardware_keyboard_disabled" \
    --argjson chromeChecked "$chrome_checked" --argjson imeChecked "$ime_checked" \
    --arg chrome "$chrome" --arg ime "$ime" --arg imeVersion "$ime_version" --arg androidFingerprint "$android_fingerprint" \
    --arg launchStatus "$launch_status" --argjson launchChromeActivity "$launch_chrome_activity" \
    --slurpfile browser "$scratch/composer-browser.json" \
    '{stage:$stage,exitCode:$exitCode,loopbackOnlyVerified:$isolated,localListenersReleased:$portsReleased,
      adbStarted:$adbStarted,emulatorStarted:$emulatorStarted,chromeChecked:$chromeChecked,imeChecked:$imeChecked,
      emulatorBooted:$emulatorBooted,guestAccountFree:$guestAccountFree,hardwareKeyboardDisabled:$hardwareKeyboardDisabled,
      chrome:$chrome,ime:$ime,imeVersion:$imeVersion,androidFingerprint:$androidFingerprint,
      chromeLaunch:{status:$launchStatus,chromeActivity:$launchChromeActivity},browser:$browser[0]}' > "$scratch/composer.json"
  exit "$result"
}
trap cleanup EXIT
trap 'exit 143' TERM
trap 'exit 130' INT

read_package_version() {
  local expected=$1 versions
  versions="$(LC_ALL=C awk '
    /^[[:space:]]*versionName=/ {
      sub(/^[[:space:]]*versionName=/, "")
      sub(/[[:space:]]+$/, "")
      if ($0 == "") exit 1
      print
    }
  ' | LC_ALL=C sort -u)" || return 1
  [[ "$versions" =~ $expected ]] || return 1
  printf '%s\n' "$versions"
}

[[ "$(id -u)" != 0 && "$(readlink /proc/self/ns/net)" != "$host_namespace" ]]
[[ "$(ip -o link show | awk -F ': ' '{print $2}')" == lo ]]
[[ -z "$(ip -4 route show)" && -z "$(ip -6 route show default)" && -z "$(ss -H -ltn)" ]]
grep -Eq '^NoNewPrivs:[[:space:]]+1$' /proc/self/status
grep -Eq '^CapBnd:[[:space:]]+0+$' /proc/self/status
isolated=true
stage=guest-kvm-access
[[ -r /dev/kvm && -w /dev/kvm ]]

stage=fixture-host
artifact="$product/frontend/dist/coglatas-web"
PLAYWRIGHT_STATIC_ROOT="$artifact" node "$product/tests/ui/serve-static.mjs" --host 127.0.0.1 --port "$port" \
  > "$scratch/composer-host.log" 2>&1 &
host_pid=$!
curl --silent --fail --noproxy '*' --retry 5 --retry-connrefused "http://127.0.0.1:$port/health" >/dev/null
curl --silent --fail --noproxy '*' "http://127.0.0.1:$port/app/dm/mobile-dm-1" -o "$scratch/composer-served-index"
[[ "$(sha256sum "$scratch/composer-served-index" | cut -d ' ' -f 1)" == "$index_sha" ]]

stage=android-avd-keyboard
avd_config="$ANDROID_AVD_HOME/composer-trial.avd/config.ini"
[[ -s "$avd_config" && ! -L "$avd_config" ]]
sed -i '/^hw.keyboard[[:space:]]*=/d' "$avd_config"
printf '\nhw.keyboard=no\n' >> "$avd_config"
[[ "$(grep -Fxc 'hw.keyboard=no' "$avd_config")" == 1 ]]
hardware_keyboard_disabled=true

stage=android-boot
adb start-server >/dev/null
adb_started=true
[[ -z "$(adb devices | tail -n +2 | tr -d '[:space:]')" ]]
emulator -avd composer-trial -port 5554 -no-window -no-audio -no-snapshot -gpu swiftshader \
  > "$scratch/composer-emulator.log" 2>&1 &
emulator_pid=$!
emulator_started=true
timeout 140 adb -s "$serial" wait-for-device
for ((attempt=0; attempt<45; attempt++)); do
  [[ "$(adb -s "$serial" shell getprop sys.boot_completed | tr -d '\r')" == 1 ]] && break
  sleep 2
done
[[ "$attempt" -lt 45 ]]
[[ "$(adb -s "$serial" shell getprop ro.kernel.qemu | tr -d '\r')" == 1 ]]
[[ "$(adb -s "$serial" shell getprop ro.build.version.sdk | tr -d '\r')" == 35 ]]
[[ "$(adb -s "$serial" shell getprop ro.product.cpu.abi | tr -d '\r')" == x86_64 ]]
android_fingerprint="$(adb -s "$serial" shell getprop ro.build.fingerprint | tr -d '\r')"
[[ "$android_fingerprint" =~ ^[[:alnum:]_./:-]+$ ]]
emulator_booted=true

stage=guest-accounts
# Count only; do not publish guest account or device diagnostics.
adb -s "$serial" shell dumpsys account | awk '
  /^[[:space:]]*Accounts: [0-9]+[[:space:]]*$/ { found = 1; if ($2 != 0) nonempty = 1 }
  END { exit !(found && !nonempty) }
'
guest_account_free=true
stage=chrome-ime-packages
chrome="$(adb -s "$serial" shell dumpsys package com.android.chrome |
  read_package_version '^[0-9]+(\.[0-9]+){3}$')"
ime="$(adb -s "$serial" shell settings get secure default_input_method | tr -d '\r')"
[[ "$ime" =~ ^[[:alnum:]_.]+/[[:alnum:]_.]+$ ]]
ime_version="$(adb -s "$serial" shell dumpsys package "${ime%%/*}" |
  read_package_version '^[[:alnum:]_.-]+$')"
chrome_checked=true
ime_checked=true

stage=chrome-local-devtools
adb -s "$serial" reverse "tcp:$port" "tcp:$port"
launch_exit=0
adb -s "$serial" shell am start -W -a android.intent.action.VIEW -d about:blank com.android.chrome \
  > "$scratch/composer-chrome.log" 2>&1 || launch_exit=$?
launch_status="$(awk '
  BEGIN { status = "unreported" }
  /^Status:[[:space:]]+ok[[:space:]]*$/ { status = "ok" }
  /^Status:[[:space:]]+timeout[[:space:]]*$/ { status = "timeout" }
  /^Error:.*unable to resolve Intent/ { status = "unresolved" }
  /^Error type [0-9]+/ || /^Error:/ { if (status != "unresolved") status = "error" }
  END { print status }
' "$scratch/composer-chrome.log")"
launch_chrome_activity="$(awk '
  BEGIN { activity = "null" }
  /^Activity:[[:space:]]+[^[:space:]]+\// {
    activity = $2 ~ /^com\.android\.chrome\// ? "true" : "false"
  }
  END { print activity }
' "$scratch/composer-chrome.log")"
if [[ "$launch_exit" != 0 ]]; then exit "$launch_exit"; fi
cdp_port="$(adb -s "$serial" forward tcp:0 localabstract:chrome_devtools_remote)"
[[ "$cdp_port" =~ ^[0-9]+$ ]]
for socket_port in "$port" "$cdp_port"; do
  ss -H -ltn "sport = :$socket_port" | awk -v port="$socket_port" '
    { if ($4 == "127.0.0.1:" port) found = 1; else if ($4 != "[::1]:" port) invalid = 1 }
    END { exit !(found && !invalid) }
  '
done
stage=native-keyboard
trial="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
node "$trial/android-composer-keyboard-trial.mjs" "$port" "$cdp_port" "$serial" "$chrome" "$scratch/composer-browser.json" "$product"
stage=complete
