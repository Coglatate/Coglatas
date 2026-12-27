#!/usr/bin/env bash
# Runs inside the Android preflight's owned, loopback-only namespace.

webview_install_attempted=false
webview_install_exit=null
webview_install_success_line=false
webview_install_package=unknown
webview_cleanup=pending
webview_package_cleanup=pending
webview_emulator_stopped=null
webview_adb_stopped=null
webview_fixture_stopped=null
webview_static_stopped=null
webview_listeners_released=null

checkpoint_webview() {
  case "$stage" in
    guest-network|guest-kvm-access|fixture-host|android-avd-keyboard|android-boot|guest-accounts|\
    webview-fixture|webview-ime-package|webview-install|webview-launch|webview-provider|\
    webview-native-keyboard|webview-fixture-receipt|webview-artifact-rehash|webview-complete|\
    webview-cleanup|runtime-cleanup) ;;
    *) return 1 ;;
  esac
  jq -n --arg stage "$stage" --argjson seconds "$SECONDS" \
    --argjson adbStarted "$adb_started" --argjson emulatorStarted "$emulator_started" \
    --argjson emulatorBooted "$emulator_booted" --argjson imeChecked "$ime_checked" --argjson isolated "$isolated" \
    --argjson attempted "$webview_install_attempted" --argjson exitCode "$webview_install_exit" \
    --argjson successLine "$webview_install_success_line" --arg packageState "$webview_install_package" \
    --arg cleanup "$webview_cleanup" --arg packageCleanup "$webview_package_cleanup" \
    --argjson emulatorStopped "$webview_emulator_stopped" --argjson adbStopped "$webview_adb_stopped" \
    --argjson fixtureStopped "$webview_fixture_stopped" --argjson staticHostStopped "$webview_static_stopped" \
    --argjson listenersReleased "$webview_listeners_released" \
    '{stage:$stage,elapsedSeconds:$seconds,adbStarted:$adbStarted,emulatorStarted:$emulatorStarted,
      emulatorBooted:$emulatorBooted,imeChecked:$imeChecked,loopbackOnlyVerified:$isolated,
      install:{attempted:$attempted,exitCode:$exitCode,successLine:$successLine,packageAfterInstall:$packageState},
      cleanup:{state:$cleanup,package:$packageCleanup,emulatorStopped:$emulatorStopped,adbStopped:$adbStopped,
        fixtureStopped:$fixtureStopped,staticHostStopped:$staticHostStopped,localListenersReleased:$listenersReleased}}' \
    > "$scratch/webview-checkpoint.next" &&
    mv -- "$scratch/webview-checkpoint.next" "$scratch/webview-checkpoint.json"
}

webview_stage() {
  stage=$1
  checkpoint_webview
}

webview_adb() {
  timeout --kill-after=2s 6s adb -s "$serial" "$@"
}

webview_package_state() {
  local packages
  if packages="$(webview_adb shell pm list packages "$webview_package" 2>/dev/null | tr -d '\r')"; then
    case "$packages" in
      "package:$webview_package") printf '%s\n' present; return ;;
      '') printf '%s\n' absent; return ;;
    esac
  fi
  printf '%s\n' unknown
}

webview_child_active() {
  {
    jobs -pr
    jobs -ps
  } > "$scratch/webview-active-jobs"
  grep -Fxq -- "$1" "$scratch/webview-active-jobs"
}

stop_webview_child() {
  local pid=$1 signal attempt
  [[ -n "$pid" ]] || return 0
  for signal in TERM KILL; do
    webview_child_active "$pid" || break
    kill -s "$signal" "$pid" 2>/dev/null || true
    for ((attempt=0; attempt<12; attempt++)); do
      webview_child_active "$pid" || break
      sleep 0.25
    done
  done
  if webview_child_active "$pid"; then return 1; fi
  wait "$pid" 2>/dev/null || true
}

close_webview_fixture() {
  [[ -n "$fixture_pid" ]] || return 0
  webview_fixture_stopped=false
  stop_webview_child "$fixture_pid" || return 1
  webview_fixture_stopped=true
  fixture_pid=
  if jq -ce 'select(.stage == "loopback-closed")' "$scratch/webview-fixture.log" > "$scratch/webview-fixture-candidate.json"; then
    mv -- "$scratch/webview-fixture-candidate.json" "$scratch/webview-fixture-receipt.json"
  else
    return 1
  fi
}

cleanup_webview() {
  local package_state uninstall checkpoint_ok=true
  webview_cleanup=in-progress
  checkpoint_webview || checkpoint_ok=false
  webview_package_cleanup=not-attempted
  if [[ "$webview_install_attempted" == true ]]; then
    package_state="$(webview_package_state)"
    webview_package_cleanup=unknown
    if [[ "$package_state" == present ]]; then
      webview_adb shell am force-stop "$webview_package" >/dev/null 2>&1 || true
      if uninstall="$(timeout --kill-after=2s 8s adb -s "$serial" uninstall "$webview_package" 2>/dev/null)" &&
          [[ "$uninstall" == Success && "$(webview_package_state)" == absent ]]; then
        webview_removed=true
        webview_package_cleanup=removed
      fi
    elif [[ "$package_state" == absent ]]; then
      webview_package_cleanup=absent
    fi
  fi
  checkpoint_webview || checkpoint_ok=false
  if [[ "$emulator_started" == true ]]; then
    timeout --kill-after=2s 8s adb -s "$serial" emu kill >/dev/null 2>&1 || true
  fi
  webview_emulator_stopped=false
  if stop_webview_child "$emulator_pid"; then webview_emulator_stopped=true; fi
  webview_adb_stopped=true
  if [[ "$adb_started" == true ]] && ! timeout --kill-after=2s 8s adb kill-server >/dev/null 2>&1; then
    webview_adb_stopped=false
  fi
  if [[ -n "$fixture_pid" ]]; then
    close_webview_fixture || printf 'null\n' > "$scratch/webview-fixture-receipt.json"
  elif [[ "$webview_fixture_stopped" == null ]]; then
    webview_fixture_stopped=true
  fi
  webview_static_stopped=false
  if stop_webview_child "$host_pid"; then webview_static_stopped=true; fi
  checkpoint_webview || checkpoint_ok=false
  [[ "$checkpoint_ok" == true && "$webview_emulator_stopped" == true && "$webview_adb_stopped" == true &&
     "$webview_fixture_stopped" == true && "$webview_static_stopped" == true &&
     "$webview_package_cleanup" != unknown &&
     ( "$webview_installed" != true || "$webview_removed" == true ) ]]
}

run_webview_trial() {
  webview_stage webview-fixture
  node "$trial/native-composer-loopback.mjs" "$port" "http://127.0.0.1:$static_port" \
    "$scratch/webview-product.json" "$scratch/webview-assets.sha256" \
    --fixture-module "$trial/android-composer-keyboard-trial.mjs" > "$scratch/webview-fixture.log" 2>/dev/null &
  fixture_pid=$!
  curl --silent --fail --noproxy '*' --retry 5 --retry-connrefused "http://127.0.0.1:$port/health" >/dev/null
  curl --silent --fail --noproxy '*' "http://127.0.0.1:$port/app/dm/mobile-dm-1" -o "$scratch/webview-served-index"
  [[ "$(sha256sum "$scratch/webview-served-index" | cut -d ' ' -f 1)" == "$index_sha" ]]

  webview_stage webview-ime-package
  ime="$(webview_adb shell settings get secure default_input_method | tr -d '\r')"
  [[ "$ime" =~ ^[[:alnum:]_.]+/[[:alnum:]_.]+$ ]]
  ime_version="$(webview_adb shell dumpsys package "${ime%%/*}" |
    read_package_version '^[[:alnum:]_.-]+$')"
  ime_checked=true

  webview_stage webview-install
  [[ "$(webview_package_state)" == absent ]]
  webview_install_attempted=true
  checkpoint_webview
  webview_install_exit=0
  timeout --kill-after=3s 25s adb -s "$serial" install --no-streaming -t "$scratch/coglatas-webview-trial.apk" \
    > "$scratch/webview-install.log" 2>&1 || webview_install_exit=$?
  if grep -Fxq Success "$scratch/webview-install.log"; then webview_install_success_line=true; fi
  checkpoint_webview
  webview_install_package="$(webview_package_state)"
  checkpoint_webview
  [[ "$webview_install_exit" == 0 && "$webview_install_success_line" == true && "$webview_install_package" == present ]]
  webview_installed=true
  webview_adb reverse "tcp:$port" "tcp:$port" >/dev/null
  ss -H -ltn "sport = :$port" | awk -v port="$port" '
    { if ($4 == "127.0.0.1:" port) found = 1; else invalid = 1 }
    END { exit !(found && !invalid) }
  '

  webview_stage webview-launch
  timeout --kill-after=2s 15s adb -s "$serial" shell am start -W -n "$webview_package/.ComposerActivity" |
    tr -d '\r' > "$scratch/webview-launch.log"
  grep -Fxq 'Status: ok' "$scratch/webview-launch.log"
  grep -Eq '^Activity:[[:space:]]+org\.coglatas\.trial\.webview/' "$scratch/webview-launch.log"

  webview_stage webview-provider
  local process_id provider_line
  process_id="$(webview_adb shell pidof "$webview_package" | tr -d '\r')"
  [[ "$process_id" =~ ^[0-9]+$ ]]
  for ((attempt=0; attempt<12; attempt++)); do
    provider_line="$(webview_adb logcat -d --pid="$process_id" -v brief -s 'CoglatasWebViewTrial:I' '*:S' |
      tr -d '\r' | sed -n 's/^I\/CoglatasWebViewTrial.*: provider=\([a-z0-9_.]*\) version=\([0-9.]*\)$/\1 \2/p')"
    [[ -z "$provider_line" ]] || break
    sleep 1
  done
  [[ "$provider_line" =~ ^(com\.google\.android\.webview|com\.android\.webview)\ ([0-9]+\.[0-9]+\.[0-9]+\.[0-9]+)$ ]]
  webview_provider_name="${BASH_REMATCH[1]}"
  webview_provider_version="${BASH_REMATCH[2]}"
  webview_adb shell dumpsys webviewupdate | tr -d '\r' > "$scratch/webview-provider.log"
  grep -Fq "Current WebView package (name, version): ($webview_provider_name, $webview_provider_version)" \
    "$scratch/webview-provider.log"

  webview_stage webview-native-keyboard
  timeout --kill-after=3s 180s node "$trial/native-webview-driver.mjs" "$serial" "$webview_package" "$trial/android-composer-keyboard-trial.mjs" \
    "$scratch/composer-browser.json"

  webview_stage webview-fixture-receipt
  close_webview_fixture
  jq -e '.sendAttempts == 1 and .acceptedSends == 1 and .csrfConfirmed and .expectedCharacter and
    .wrongOrigin == 0 and .forbiddenWrites == 0' "$scratch/webview-fixture-receipt.json" >/dev/null
  webview_adb reverse --remove "tcp:$port" >/dev/null

  webview_stage webview-artifact-rehash
  node "$trial/native-composer-loopback.mjs" --verify-artifact "$scratch/webview-product.json" "$scratch/webview-assets.sha256" >/dev/null
}
