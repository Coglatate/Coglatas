#!/usr/bin/env bash
set -euo pipefail

image_tag='system-images;android-35;google_apis_playstore;x86_64'
serial=emulator-5554
stage=workflow-identity
out="${RUNNER_TEMP:?}/android-keyboard-preflight"
mkdir -p "$out"
scratch="$(mktemp -d "$RUNNER_TEMP/android-keyboard.XXXXXXXX")"
emulator_pid=
adb_owned=false
workflow_head=
workflow_tree=
kvm_access=
kvm_acl_pending=false
kvm_acl_restored=false
chrome_version=
ime=
ime_version=
image_fingerprint=
sdk_executable=
missing_libraries=
libpulse_version=
cleanup() {
  local result=$?
  trap - EXIT
  set +e
  if [[ -n "$emulator_pid" ]]; then adb -s "$serial" emu kill >/dev/null 2>&1; fi
  if [[ -n "$emulator_pid" ]]; then kill "$emulator_pid" >/dev/null 2>&1; wait "$emulator_pid" 2>/dev/null; fi
  if [[ "$adb_owned" == true ]]; then adb kill-server >/dev/null 2>&1; fi
  if [[ "$kvm_acl_pending" == true && -c /dev/kvm && ! -L /dev/kvm ]]; then
    if getfacl -cn -- /dev/kvm | cmp -s - "$scratch/kvm-acl"; then
      kvm_acl_restored=true
    elif sudo -n -- setfacl --no-mask --set-file=- -- /dev/kvm < "$scratch/kvm-acl" &&
        getfacl -cn -- /dev/kvm | cmp -s - "$scratch/kvm-acl"; then
      kvm_acl_restored=true
    fi
  fi
  local released=false
  if [[ "$adb_owned" == true ]] && [[ -z "$(ss -H -ltn '( sport = :5037 or sport = :5554 or sport = :5555 )')" ]]; then
    released=true
  fi
  if [[ "$result" == 0 && "$released" != true ]]; then
    result=1
    stage=cleanup
  fi
  if [[ "$result" == 0 && "$kvm_acl_pending" == true && "$kvm_acl_restored" != true ]]; then
    result=1
    stage=kvm-acl-cleanup
  fi
  jq -n --arg stage "$stage" --arg workflowHead "$workflow_head" --arg workflowTree "$workflow_tree" \
    --arg eventSha "${GITHUB_SHA:-}" --arg runnerImage "${ImageVersion:-}" --arg chrome "$chrome_version" \
    --arg ime "$ime" --arg imeVersion "$ime_version" --arg android "$image_fingerprint" \
    --arg kvmAccess "$kvm_access" --argjson aclPending "$kvm_acl_pending" --argjson aclRestored "$kvm_acl_restored" \
    --arg sdkExecutable "$sdk_executable" --arg missingLibraries "$missing_libraries" \
    --arg libpulseVersion "$libpulse_version" \
    --argjson exit "$result" --argjson released "$released" \
    '{scope:"Android emulator package and IME preflight",stage:$stage,exitCode:$exit,
      workflowHead:$workflowHead,workflowTree:$workflowTree,eventSha:$eventSha,ownedPortsReleased:$released,
      runnerImage:$runnerImage,kvmAccess:$kvmAccess,kvmAclRestoreRequired:$aclPending,kvmAclRestored:$aclRestored,
      sdkExecutable:$sdkExecutable,missingLibraries:($missingLibraries | split("\n") | map(select(length > 0))),
      libpulse0Amd64Version:$libpulseVersion,
      emulator:"37.3.10",adb:"37.0.3",image:"android-35 Google Play x86_64 rev9",
      profile:"pixel_6",chrome:$chrome,ime:$ime,imeVersion:$imeVersion,androidFingerprint:$android}' > "$out/receipt.json"
  exit "$result"
}
trap cleanup EXIT

[[ "${GITHUB_EVENT_NAME:-}" == pull_request && "${EXPECTED_WORKFLOW_SHA:-}" =~ ^[a-f0-9]{40}$ ]]
[[ "$(git rev-parse HEAD)" == "$EXPECTED_WORKFLOW_SHA" && -z "$(git status --porcelain)" ]]
workflow_head="$EXPECTED_WORKFLOW_SHA"
workflow_tree="$(git rev-parse 'HEAD^{tree}')"
[[ "$workflow_tree" =~ ^[a-f0-9]{40}$ ]]
stage=runner-metadata
[[ "${PREFLIGHT_RUNNER_ENVIRONMENT:-}" == github-hosted &&
   "${RUNNER_OS:-}" == Linux && "${RUNNER_ARCH:-}" == X64 && -n "${ImageVersion:-}" ]]
stage=kvm-device
[[ -c /dev/kvm && ! -L /dev/kvm ]]
if [[ -r /dev/kvm && -w /dev/kvm ]]; then
  kvm_access=existing
else
  kvm_access=denied
  stage=kvm-acl-tools
  command -v getfacl >/dev/null
  command -v setfacl >/dev/null
  command -v sudo >/dev/null
  stage=kvm-acl-grant
  getfacl -cn -- /dev/kvm > "$scratch/kvm-acl"
  kvm_acl_pending=true
  sudo -n -- setfacl --no-mask -m "u:$UID:rw" -- /dev/kvm
  stage=kvm-acl-effective
  [[ -r /dev/kvm && -w /dev/kvm ]]
  kvm_access=job-uid-acl
fi

stage=sdk-environment
runner_sdk="${ANDROID_SDK_ROOT:-${ANDROID_HOME:?}}"
export ANDROID_AVD_HOME="$scratch/avd"
export ANDROID_USER_HOME="$scratch/android-user"
export ANDROID_HOME="$scratch/sdk"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
mkdir -p "$ANDROID_HOME/system-images/android-35/google_apis_playstore" "$ANDROID_AVD_HOME" "$ANDROID_USER_HOME"
if [[ -d "$runner_sdk/licenses" ]]; then cp -a "$runner_sdk/licenses" "$ANDROID_HOME/"; fi
fetch_zip() {
  local relative=$1 digest=$2 destination=$3 bytes=$4
  curl --silent --show-error --fail --proto '=https' --max-time 360 \
    "https://dl.google.com/android/repository/$relative" -o "$scratch/sdk.zip"
  [[ "$(stat -c %s "$scratch/sdk.zip")" == "$bytes" ]]
  printf '%s  %s\n' "$digest" "$scratch/sdk.zip" | sha1sum --check --status
  unzip -q "$scratch/sdk.zip" -d "$destination"
  rm -- "$scratch/sdk.zip"
}
read_missing_libraries() {
  LC_ALL=C sed -nE \
    -e 's/^[[:space:]]*((lib|ld-)[A-Za-z0-9_.+-]{1,64}\.so(\.[0-9]{1,6}){0,4})[[:space:]]+=>[[:space:]]+not found[[:space:]]*$/\1/p' \
    -e 's/^.*error while loading shared libraries: ((lib|ld-)[A-Za-z0-9_.+-]{1,64}\.so(\.[0-9]{1,6}){0,4}): cannot open shared object file:.*$/\1/p' "$1" |
    LC_ALL=C sort -u | awk 'NR <= 8'
}
check_loader() {
  local binary=$1 result=0
  [[ -x "$binary" ]] || return 127
  LC_ALL=C ldd "$binary" > "$scratch/sdk-command.log" 2>&1 || result=$?
  missing_libraries="$(read_missing_libraries "$scratch/sdk-command.log")"
  if [[ "$result" != 0 ]] && ! grep -Eq '^[[:space:]]*(not a dynamic executable|statically linked)[[:space:]]*$' "$scratch/sdk-command.log"; then
    return "$result"
  fi
  [[ -z "$missing_libraries" ]]
}
sdk_run() {
  local result=0
  LC_ALL=C "$@" > "$scratch/sdk-command.log" 2>&1 || result=$?
  if [[ "$result" != 0 ]]; then
    missing_libraries="$(read_missing_libraries "$scratch/sdk-command.log")"
  fi
  return "$result"
}

avdmanager="$runner_sdk/cmdline-tools/latest/bin/avdmanager"
stage=sdk-cmdline-tools-version
sdk_executable=avdmanager
grep -E '^Pkg.Revision[[:space:]]*=[[:space:]]*12\.0$' "$runner_sdk/cmdline-tools/latest/source.properties" >/dev/null
stage=sdk-cmdline-tools-executable
sdk_run "$avdmanager" list device -c
grep -Fxq 'pixel_6' "$scratch/sdk-command.log"

stage=sdk-adb-archive
sdk_executable=
fetch_zip platform-tools_r37.0.3-linux.zip e1579b288a7ae4e9bc28dedec6a154d78b3c04ed "$ANDROID_HOME" 9571024
stage=sdk-adb-loader
sdk_executable=adb
check_loader "$ANDROID_HOME/platform-tools/adb"
stage=sdk-adb-version
sdk_run "$ANDROID_HOME/platform-tools/adb" version
grep -q 'Version 37.0.3-' "$scratch/sdk-command.log"

stage=sdk-emulator-runtime-library
sdk_executable=emulator
grep -Fxq 'VERSION_CODENAME=noble' /etc/os-release
[[ "$(dpkg --print-architecture)" == amd64 ]]
libpulse_path=/usr/lib/x86_64-linux-gnu/libpulse.so.0
if [[ ! -r "$libpulse_path" ]]; then
  apt_sources=/etc/apt/sources.list.d/ubuntu.sources
  grep -Fxq 'Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg' "$apt_sources"
  apt_options=(-o "Dir::Etc::sourcelist=$apt_sources" -o 'Dir::Etc::sourceparts=-'
    -o 'Acquire::AllowInsecureRepositories=false' -o 'APT::Get::AllowUnauthenticated=false')
  sudo -n -- apt-get "${apt_options[@]}" update
  sudo -n -- apt-get "${apt_options[@]}" install -y --no-upgrade --no-remove --no-install-recommends libpulse0:amd64
fi
[[ -r "$libpulse_path" ]]
dpkg-query -L libpulse0:amd64 | grep -Fxq "$libpulse_path"
libpulse_identity="$(dpkg-query -W -f='${db:Status-Status} ${Version}' libpulse0:amd64)"
if [[ "$libpulse_identity" =~ ^installed\ ([[:alnum:].+~:-]{1,64})$ ]]; then
  libpulse_version="${BASH_REMATCH[1]}"
else
  exit 1
fi

stage=sdk-emulator-archive
sdk_executable=
fetch_zip emulator-linux_x64-16970787.zip 5f7314368fc6c05c937f6991bb4106214dc389e7 "$ANDROID_HOME" 350068887
stage=sdk-emulator-loader
sdk_executable=emulator
check_loader "$ANDROID_HOME/emulator/emulator"
stage=sdk-emulator-version
sdk_run "$ANDROID_HOME/emulator/emulator" -version
grep -q '37.3.10' "$scratch/sdk-command.log"
stage=sdk-emulator-acceleration
sdk_run "$ANDROID_HOME/emulator/emulator" -accel-check
grep -qi 'KVM.*usable' "$scratch/sdk-command.log"

stage=sdk-system-image
sdk_executable=
image_path="$ANDROID_HOME/system-images/android-35/google_apis_playstore"
fetch_zip sys-img/google_apis_playstore/x86_64-35_r09.zip 2f0054868e6aab3c098acd3decba17a82aed4176 "$image_path" 1762061559
export PATH="$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH"
tr -d '\r' < "$image_path/x86_64/source.properties" | grep -E '^Pkg.Revision[[:space:]]*=[[:space:]]*9$' >/dev/null
stage=sdk-avd-create
sdk_executable=avdmanager
sdk_run "$avdmanager" create avd --name composer-trial --package "$image_tag" --device pixel_6 <<< 'no'
sed -i '/^hw.keyboard[[:space:]]*=/d' "$ANDROID_AVD_HOME/composer-trial.avd/config.ini"
printf '\nhw.keyboard=no\n' >> "$ANDROID_AVD_HOME/composer-trial.avd/config.ini"

stage=boot
sdk_executable=
[[ -z "$(ss -H -ltn '( sport = :5037 or sport = :5554 or sport = :5555 )')" ]]
adb start-server >/dev/null
adb_owned=true
[[ -z "$(adb devices | tail -n +2 | tr -d '[:space:]')" ]]
emulator -avd composer-trial -port 5554 -no-window -no-audio -no-snapshot -gpu swiftshader \
  > "$scratch/emulator.log" 2>&1 &
emulator_pid=$!
timeout 140 adb -s "$serial" wait-for-device
for ((attempt=0; attempt<45; attempt++)); do
  [[ "$(adb -s "$serial" shell getprop sys.boot_completed | tr -d '\r')" == 1 ]] && break
  sleep 2
done
[[ "$attempt" -lt 45 && "$(adb -s "$serial" shell getprop ro.kernel.qemu | tr -d '\r')" == 1 ]]
image_fingerprint="$(adb -s "$serial" shell getprop ro.build.fingerprint | tr -d '\r')"
[[ "$image_fingerprint" =~ ^[[:alnum:]_./:-]+$ ]]
[[ "$(adb -s "$serial" shell getprop ro.build.version.sdk | tr -d '\r')" == 35 ]]
[[ "$(adb -s "$serial" shell getprop ro.product.cpu.abi | tr -d '\r')" == x86_64 ]]
stage=chrome-ime
chrome_version="$(adb -s "$serial" shell dumpsys package com.android.chrome | sed -n 's/.*versionName=\([0-9.]*\).*/\1/p' | tr -d '\r')"
ime="$(adb -s "$serial" shell settings get secure default_input_method | tr -d '\r')"
[[ "$chrome_version" =~ ^[0-9]+(\.[0-9]+){3}$ && "$ime" =~ ^[[:alnum:]_.]+/[[:alnum:]_.]+$ ]]
ime_version="$(adb -s "$serial" shell dumpsys package "${ime%%/*}" | sed -n 's/.*versionName=\([[:alnum:]_.-]*\).*/\1/p' | tr -d '\r')"
[[ "$ime_version" =~ ^[[:alnum:]_.-]+$ ]]
stage=preflight-complete
