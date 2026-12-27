#!/usr/bin/env bash
# Runs inside the Android preflight's owned, loopback-only namespace.

close_webview_fixture() {
  [[ -n "$fixture_pid" ]] || return 0
  kill -TERM "$fixture_pid" 2>/dev/null || return 1
  wait "$fixture_pid" || return 1
  fixture_pid=
  if jq -ce 'select(.stage == "loopback-closed")' "$scratch/webview-fixture.log" > "$scratch/webview-fixture-candidate.json"; then
    mv -- "$scratch/webview-fixture-candidate.json" "$scratch/webview-fixture-receipt.json"
  else
    return 1
  fi
}

run_webview_trial() {
  stage=webview-fixture
  node "$trial/native-composer-loopback.mjs" "$port" "http://127.0.0.1:$static_port" \
    "$scratch/webview-product.json" "$scratch/webview-assets.sha256" \
    --fixture-module "$trial/android-composer-keyboard-trial.mjs" > "$scratch/webview-fixture.log" 2>/dev/null &
  fixture_pid=$!
  curl --silent --fail --noproxy '*' --retry 5 --retry-connrefused "http://127.0.0.1:$port/health" >/dev/null
  curl --silent --fail --noproxy '*' "http://127.0.0.1:$port/app/dm/mobile-dm-1" -o "$scratch/webview-served-index"
  [[ "$(sha256sum "$scratch/webview-served-index" | cut -d ' ' -f 1)" == "$index_sha" ]]

  stage=webview-ime-package
  ime="$(adb -s "$serial" shell settings get secure default_input_method | tr -d '\r')"
  [[ "$ime" =~ ^[[:alnum:]_.]+/[[:alnum:]_.]+$ ]]
  ime_version="$(adb -s "$serial" shell dumpsys package "${ime%%/*}" |
    read_package_version '^[[:alnum:]_.-]+$')"
  ime_checked=true

  stage=webview-install
  [[ -z "$(adb -s "$serial" shell pm path "$webview_package")" ]]
  timeout 25 adb -s "$serial" install --no-streaming -t "$scratch/coglatas-webview-trial.apk" | grep -Fxq Success
  webview_installed=true
  adb -s "$serial" reverse "tcp:$port" "tcp:$port" >/dev/null
  ss -H -ltn "sport = :$port" | awk -v port="$port" '
    { if ($4 == "127.0.0.1:" port) found = 1; else invalid = 1 }
    END { exit !(found && !invalid) }
  '

  stage=webview-launch
  timeout 15 adb -s "$serial" shell am start -W -n "$webview_package/.ComposerActivity" |
    tr -d '\r' > "$scratch/webview-launch.log"
  grep -Fxq 'Status: ok' "$scratch/webview-launch.log"
  grep -Eq '^Activity:[[:space:]]+org\.coglatas\.trial\.webview/' "$scratch/webview-launch.log"

  stage=webview-provider
  local process_id provider_line
  process_id="$(adb -s "$serial" shell pidof "$webview_package" | tr -d '\r')"
  [[ "$process_id" =~ ^[0-9]+$ ]]
  for ((attempt=0; attempt<12; attempt++)); do
    provider_line="$(adb -s "$serial" logcat -d --pid="$process_id" -v brief -s 'CoglatasWebViewTrial:I' '*:S' |
      tr -d '\r' | sed -n 's/^I\/CoglatasWebViewTrial.*: provider=\([a-z0-9_.]*\) version=\([0-9.]*\)$/\1 \2/p')"
    [[ -z "$provider_line" ]] || break
    sleep 1
  done
  [[ "$provider_line" =~ ^(com\.google\.android\.webview|com\.android\.webview)\ ([0-9]+\.[0-9]+\.[0-9]+\.[0-9]+)$ ]]
  webview_provider_name="${BASH_REMATCH[1]}"
  webview_provider_version="${BASH_REMATCH[2]}"
  adb -s "$serial" shell dumpsys webviewupdate | tr -d '\r' > "$scratch/webview-provider.log"
  grep -Fq "Current WebView package (name, version): ($webview_provider_name, $webview_provider_version)" \
    "$scratch/webview-provider.log"

  stage=webview-native-keyboard
  node "$trial/native-webview-driver.mjs" "$serial" "$webview_package" "$trial/android-composer-keyboard-trial.mjs" \
    "$scratch/composer-browser.json"

  stage=webview-fixture-receipt
  close_webview_fixture
  jq -e '.sendAttempts == 1 and .acceptedSends == 1 and .csrfConfirmed and .expectedCharacter and
    .wrongOrigin == 0 and .forbiddenWrites == 0' "$scratch/webview-fixture-receipt.json" >/dev/null
  adb -s "$serial" reverse --remove "tcp:$port" >/dev/null

  stage=webview-artifact-rehash
  node "$trial/native-composer-loopback.mjs" --verify-artifact "$scratch/webview-product.json" "$scratch/webview-assets.sha256" >/dev/null
}
