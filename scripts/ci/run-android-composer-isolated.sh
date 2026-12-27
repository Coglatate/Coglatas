#!/usr/bin/env bash
set -euo pipefail

scratch=$1
product=$2
host_namespace=$3
index_sha=$4
mode=${5:---native-composer}
[[ "$mode" == --native-composer || "$mode" == --native-webview ]]
stage=guest-network
serial=emulator-5554
port=4173
static_port=$port
[[ "$mode" != --native-webview ]] || static_port=4174
host_pid=
fixture_pid=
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
webview_package=org.coglatas.trial.webview
webview_installed=false
webview_removed=false
webview_provider_name=
webview_provider_version=
webview_provider_matched=false
printf 'null\n' > "$scratch/composer-browser.json"
printf 'null\n' > "$scratch/webview-fixture-receipt.json"
if [[ "$mode" == --native-webview ]]; then
  trial="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
  source "$trial/run-android-webview-isolated.sh"
fi
cleanup() {
  local result=$?
  local released=false replay_output="$scratch/composer.json"
  trap - EXIT
  set +e
  if [[ "$mode" == --native-webview ]]; then
    local cleanup_ok=false listeners
    replay_output="$scratch/composer.next"
    if cleanup_webview; then cleanup_ok=true; fi
    if [[ "$isolated" == true ]] && listeners="$(timeout --kill-after=2s 4s ss -H -ltn)" &&
        [[ -z "$listeners" ]]; then released=true; fi
    webview_listeners_released=$released
    webview_cleanup=incomplete
    if [[ "$cleanup_ok" == true && "$released" == true ]]; then
      webview_cleanup=verified
    elif [[ "$result" == 0 ]]; then
      result=1
      stage=webview-cleanup
    fi
    if ! checkpoint_webview && [[ "$result" == 0 ]]; then result=1; stage=webview-cleanup; fi
  else
    if [[ "$emulator_started" == true ]]; then timeout 8 adb -s "$serial" emu kill >/dev/null 2>&1; fi
    if [[ -n "$emulator_pid" ]]; then kill "$emulator_pid" 2>/dev/null; wait "$emulator_pid" 2>/dev/null; fi
    if [[ "$adb_started" == true ]]; then timeout 8 adb kill-server >/dev/null 2>&1; fi
    if [[ -n "$host_pid" ]]; then kill "$host_pid" 2>/dev/null; wait "$host_pid" 2>/dev/null; fi
    if [[ "$isolated" == true ]] && [[ -z "$(ss -H -ltn)" ]]; then released=true; fi
  fi
  if [[ "$result" == 0 && "$released" != true ]]; then result=1; stage=runtime-cleanup; fi
  jq -n --arg stage "$stage" --argjson exitCode "$result" --argjson isolated "$isolated" \
    --argjson portsReleased "$released" --argjson adbStarted "$adb_started" --argjson emulatorStarted "$emulator_started" \
    --argjson emulatorBooted "$emulator_booted" --argjson guestAccountFree "$guest_account_free" \
    --argjson hardwareKeyboardDisabled "$hardware_keyboard_disabled" \
    --argjson chromeChecked "$chrome_checked" --argjson imeChecked "$ime_checked" \
    --arg chrome "$chrome" --arg ime "$ime" --arg imeVersion "$ime_version" --arg androidFingerprint "$android_fingerprint" \
    --arg launchStatus "$launch_status" --argjson launchChromeActivity "$launch_chrome_activity" \
    --arg mode "$mode" --arg providerName "$webview_provider_name" --arg providerVersion "$webview_provider_version" \
    --argjson providerMatched "$webview_provider_matched" \
    --argjson webviewRemoved "$webview_removed" --slurpfile fixture "$scratch/webview-fixture-receipt.json" \
    --slurpfile browser "$scratch/composer-browser.json" \
    '{stage:$stage,exitCode:$exitCode,loopbackOnlyVerified:$isolated,localListenersReleased:$portsReleased,
      adbStarted:$adbStarted,emulatorStarted:$emulatorStarted,chromeChecked:$chromeChecked,imeChecked:$imeChecked,
      emulatorBooted:$emulatorBooted,guestAccountFree:$guestAccountFree,hardwareKeyboardDisabled:$hardwareKeyboardDisabled,
      chrome:$chrome,ime:$ime,imeVersion:$imeVersion,androidFingerprint:$androidFingerprint,
      chromeLaunch:{status:$launchStatus,chromeActivity:$launchChromeActivity},browser:$browser[0]}
      + (if $mode=="--native-webview" then {webView:{providerPackage:$providerName,providerVersion:$providerVersion,
        providerMatchesAndroid:$providerMatched,
        hostWindowPolicy:"adjustResize and system-bar/IME inset padding",packageRemoved:$webviewRemoved,
        fixture:$fixture[0]}} else {} end)' > "$replay_output"
  local receipt_status=$?
  if [[ "$mode" == --native-webview ]]; then
    if [[ "$receipt_status" != 0 ]] || ! mv -- "$replay_output" "$scratch/composer.json"; then
      if [[ "$result" == 0 ]]; then result=1; fi
    fi
  fi
  exit "$result"
}
trap cleanup EXIT
trap 'exit 143' TERM
trap 'exit 130' INT
if [[ "$mode" == --native-webview ]]; then checkpoint_webview; fi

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
if [[ "$mode" == --native-webview ]]; then checkpoint_webview; fi
artifact="$product/frontend/dist/coglatas-web"
PLAYWRIGHT_STATIC_ROOT="$artifact" node "$product/tests/ui/serve-static.mjs" --host 127.0.0.1 --port "$static_port" \
  > "$scratch/composer-host.log" 2>&1 &
host_pid=$!
curl --silent --fail --noproxy '*' --retry 5 --retry-connrefused "http://127.0.0.1:$static_port/health" >/dev/null
curl --silent --fail --noproxy '*' "http://127.0.0.1:$static_port/app/dm/mobile-dm-1" -o "$scratch/composer-served-index"
[[ "$(sha256sum "$scratch/composer-served-index" | cut -d ' ' -f 1)" == "$index_sha" ]]

stage=android-avd-keyboard
avd_config="$ANDROID_AVD_HOME/composer-trial.avd/config.ini"
[[ -s "$avd_config" && ! -L "$avd_config" ]]
sed -i '/^hw.keyboard[[:space:]]*=/d' "$avd_config"
printf '\nhw.keyboard=no\n' >> "$avd_config"
[[ "$(grep -Fxc 'hw.keyboard=no' "$avd_config")" == 1 ]]
hardware_keyboard_disabled=true

stage=android-boot
if [[ "$mode" == --native-webview ]]; then checkpoint_webview; fi
adb start-server >/dev/null
adb_started=true
[[ -z "$(adb devices | tail -n +2 | tr -d '[:space:]')" ]]
emulator -avd composer-trial -port 5554 -no-window -no-audio -no-snapshot -gpu swiftshader \
  > "$scratch/composer-emulator.log" 2>&1 &
emulator_pid=$!
emulator_started=true
if [[ "$mode" == --native-webview ]]; then checkpoint_webview; fi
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
if [[ "$mode" == --native-webview ]]; then checkpoint_webview; fi
# Count only; do not publish guest account or device diagnostics.
adb -s "$serial" shell dumpsys account | awk '
  /^[[:space:]]*Accounts: [0-9]+[[:space:]]*$/ { found = 1; if ($2 != 0) nonempty = 1 }
  END { exit !(found && !nonempty) }
'
guest_account_free=true
if [[ "$mode" == --native-webview ]]; then
  run_webview_trial
  webview_stage webview-complete
  exit 0
fi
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
