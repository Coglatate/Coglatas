#!/usr/bin/env bash
set -euo pipefail

image_tag='system-images;android-35;google_apis_playstore;x86_64'
mode="${1:---avd-create-only}"
[[ "$#" -le 1 && ( "$mode" == --native-composer || "$mode" == --native-webview || "$mode" == --avd-create-only ) ]]
stage=workflow-identity
out="${RUNNER_TEMP:?}/android-keyboard-preflight"
mkdir -p "$out"
scratch="$(mktemp -d "$RUNNER_TEMP/android-keyboard.XXXXXXXX")"
workflow_head=
workflow_tree=
kvm_access=
kvm_acl_pending=false
kvm_acl_restored=false
sdk_executable=
missing_libraries=
libpulse_version=
avd_create_cause=
avd_device_listed=false
avd_launcher_declares_sdk_root=false
avd_launcher_root_matches_image=false
image_package_xml_present=false
avd_target_query_ok=false
avd_android35_target_listed=false
sdk_installed_query_ok=false
sdk_image_registered=false
emulator_installed_query_ok=false
emulator_exact_registered=false
emulator_stable_catalog_verified=false
emulator_stable_offer_verified=false
emulator_license_unchanged=false
emulator_hardware_readable=false
avd_expected_abi_observed=false
avd_ini_created=false
avd_config_created=false
product_source=47745213438c5f77dd94ccac93fee5a7a111319b
product_tree=1845333ebd54f098279f305a8ffb12937575f8d7
product_path=
artifact_inventory_sha=
artifact_index_sha=
webview_apk_sha=
printf 'null\n' > "$scratch/composer.json"
printf 'null\n' > "$scratch/webview-checkpoint.json"
cleanup() {
  local result=$?
  trap - EXIT
  set +e
  if [[ -n "$product_path" ]] && ! git worktree remove --force "$product_path"; then
    if [[ "$result" == 0 ]]; then result=1; stage=product-checkout-cleanup; fi
  fi
  if [[ "$kvm_acl_pending" == true && -c /dev/kvm && ! -L /dev/kvm ]]; then
    if getfacl -cn -- /dev/kvm | cmp -s - "$scratch/kvm-acl"; then
      kvm_acl_restored=true
    elif sudo -n -- setfacl --no-mask --set-file=- -- /dev/kvm < "$scratch/kvm-acl" &&
        getfacl -cn -- /dev/kvm | cmp -s - "$scratch/kvm-acl"; then
      kvm_acl_restored=true
    fi
  fi
  if [[ "$result" == 0 && "$kvm_acl_pending" == true && "$kvm_acl_restored" != true ]]; then
    result=1
    stage=kvm-acl-cleanup
  fi
  jq -n --arg stage "$stage" --arg workflowHead "$workflow_head" --arg workflowTree "$workflow_tree" \
    --arg eventSha "${GITHUB_SHA:-}" --arg runnerImage "${ImageVersion:-}" \
    --arg kvmAccess "$kvm_access" --argjson aclPending "$kvm_acl_pending" --argjson aclRestored "$kvm_acl_restored" \
    --arg sdkExecutable "$sdk_executable" --arg missingLibraries "$missing_libraries" \
    --arg libpulseVersion "$libpulse_version" \
    --arg avdCreateCause "$avd_create_cause" --argjson avdDeviceListed "$avd_device_listed" \
    --argjson launcherDeclaresRoot "$avd_launcher_declares_sdk_root" --argjson launcherRootMatches "$avd_launcher_root_matches_image" \
    --argjson imagePackageXml "$image_package_xml_present" --argjson targetQueryOk "$avd_target_query_ok" \
    --argjson targetListed "$avd_android35_target_listed" --argjson installedQueryOk "$sdk_installed_query_ok" \
    --argjson imageRegistered "$sdk_image_registered" \
    --argjson emulatorQueryOk "$emulator_installed_query_ok" --argjson emulatorRegistered "$emulator_exact_registered" \
    --argjson emulatorCatalogVerified "$emulator_stable_catalog_verified" --argjson emulatorOfferVerified "$emulator_stable_offer_verified" \
    --argjson emulatorLicenseUnchanged "$emulator_license_unchanged" \
    --argjson emulatorHardwareReadable "$emulator_hardware_readable" --argjson abiObserved "$avd_expected_abi_observed" \
    --argjson avdIniCreated "$avd_ini_created" --argjson avdConfigCreated "$avd_config_created" \
    --arg mode "$mode" --arg productSource "$product_source" --arg productTree "$product_tree" \
    --arg inventory "$artifact_inventory_sha" --arg indexSha "$artifact_index_sha" --arg apkSha "$webview_apk_sha" \
    --slurpfile composer "$scratch/composer.json" --slurpfile webviewCheckpoint "$scratch/webview-checkpoint.json" \
    --argjson exit "$result" \
    '{scope:(if $mode=="--native-composer" then "Android emulator native keyboard DM fixture"
        elif $mode=="--native-webview" then "Android emulator embedded WebView native keyboard DM fixture"
        else "Android AVD creation only" end),
      stage:$stage,exitCode:$exit,
      workflowHead:$workflowHead,workflowTree:$workflowTree,eventSha:$eventSha,
      adbStarted:($composer[0].adbStarted // false),emulatorStarted:($composer[0].emulatorStarted // false),
      chromeChecked:($composer[0].chromeChecked // false),imeChecked:($composer[0].imeChecked // false),
      composer:(if $mode=="--avd-create-only" then null else {productSource:$productSource,productTree:$productTree,
        artifactInventorySha256:$inventory,indexSha256:$indexSha,replay:$composer[0]} end),
      webViewApkSha256:(if $mode=="--native-webview" then $apkSha else null end),
      runnerImage:$runnerImage,kvmAccess:$kvmAccess,kvmAclRestoreRequired:$aclPending,kvmAclRestored:$aclRestored,
      sdkExecutable:$sdkExecutable,missingLibraries:($missingLibraries | split("\n") | map(select(length > 0))),
      libpulse0Amd64Version:$libpulseVersion,
      avdCreateCause:$avdCreateCause,
      emulatorDiscovery:{installedQueryOk:$emulatorQueryOk,exactVersionRegistered:$emulatorRegistered,
        stableCatalogVerified:$emulatorCatalogVerified,stableOfferVerified:$emulatorOfferVerified,
        existingLicenseUnchanged:$emulatorLicenseUnchanged,
        hardwareDefinitionsReadable:$emulatorHardwareReadable},
      avdDiscovery:{deviceListed:$avdDeviceListed,launcherDeclaresToolsRoot:$launcherDeclaresRoot,
        launcherRootMatchesImageRoot:$launcherRootMatches,archivePackageXmlPresent:$imagePackageXml,
        targetQueryOk:$targetQueryOk,android35TargetListed:$targetListed,
        installedQueryOk:$installedQueryOk,exactImageRegistered:$imageRegistered,
        expectedAbiSelectionObserved:$abiObserved,iniCreated:$avdIniCreated,configCreated:$avdConfigCreated},
      emulator:"37.3.10",adb:"37.0.3",image:"android-35 Google Play x86_64 rev9",
      profile:"pixel_6"}
      + (if $mode=="--native-webview" then {webViewCheckpoint:$webviewCheckpoint[0]} else {} end)' > "$out/receipt.json"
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
classify_avd_failure() {
  local log=$1
  if LC_ALL=C grep -Eiq '^([[:space:]]*error: )?"?emulator"? package must be installed!$' "$log"; then
    printf '%s\n' emulator-package-unavailable
  elif LC_ALL=C grep -Eiq '^([[:space:]]*(warning|error): )?(could not|cannot|failed to|unable to) (find|open|read|parse) .*hardware(-properties\.ini| definitions| configuration)' "$log"; then
    printf '%s\n' emulator-hardware-definitions
  elif LC_ALL=C grep -Eiq '^([[:space:]]*error: )?(failed to create sd card in the avd folder\.|an error occurred reading the sd card image\.|an error occurred while creating avd:|failed to (create|write) .+config\.ini)' "$log"; then
    printf '%s\n' avd-filesystem-or-sd-card
  elif LC_ALL=C grep -Eiq '^([[:space:]]*error: )?(package path is not valid|package .+ contains no system images|system image .+ (not installed|not found))' "$log"; then
    printf '%s\n' package-unavailable
  elif LC_ALL=C grep -Eiq '^([[:space:]]*error: )?(no device found matching|invalid device (id|definition)|unknown device)' "$log"; then
    printf '%s\n' invalid-device
  elif LC_ALL=C grep -Eiq '^([[:space:]]*(warning|error): )?(the tools directory property is not set|could not determine sdk root|android_home and android_sdk_root (are|point to) different)' "$log"; then
    printf '%s\n' sdk-root-mismatch
  elif LC_ALL=C grep -Eiq '^([[:space:]]*(warning|error): )?(license for .+ not accepted|licenses? for .+ (have|has) not been accepted|failed to (read|create) .+avd folder|avd name .+ contains invalid characters)' "$log"; then
    printf '%s\n' license-or-setup
  elif LC_ALL=C grep -Eiq '^([[:space:]]*error: )?AVD not created\.$' "$log"; then
    printf '%s\n' generic-avd-creation
  else
    printf '%s\n' unclassified
  fi
}
registered_sdk_package() {
  awk -F '|' -v path="$1" -v version="$2" '
    NF >= 2 {
      gsub(/^[[:space:]]+|[[:space:]]+$/, "", $1)
      gsub(/^[[:space:]]+|[[:space:]]+$/, "", $2)
      if ($1 == path && $2 == version) found = 1
    }
    END { exit !found }
  ' "$3"
}
verify_emulator_catalog() {
  python3 - "$1" <<'PY'
import sys
import xml.etree.ElementTree as ET

repo = ET.parse(sys.argv[1]).getroot()
stable = [
    package for package in repo.findall("remotePackage")
    if package.get("path") == "emulator"
    and (channel := package.find("channelRef")) is not None
    and channel.get("ref") == "channel-0"
]
if len(stable) != 1:
    sys.exit("Expected one official stable emulator package")
package = stable[0]
revision = tuple(package.findtext(f"revision/{part}") for part in ("major", "minor", "micro"))
license_ref = package.find("uses-license")
linux = [
    archive for archive in package.findall("archives/archive")
    if archive.findtext("host-os") == "linux"
    and archive.findtext("host-arch") in (None, "x64", "x86_64")
]
if (
    revision != ("37", "3", "10")
    or package.find("revision/preview") is not None
    or license_ref is None
    or license_ref.get("ref") != "android-sdk-license"
    or package.findall("dependencies/dependency")
    or len(linux) != 1
    or linux[0].findtext("complete/url") != "emulator-linux_x64-16970787.zip"
    or linux[0].findtext("complete/checksum") != "5f7314368fc6c05c937f6991bb4106214dc389e7"
    or linux[0].findtext("complete/size") != "350068887"
):
    sys.exit("Official stable emulator archive identity no longer matches the pinned package")
PY
}
record_avd_creation_markers() {
  if grep -Fxq 'Auto-selecting single ABI x86_64' "$scratch/sdk-command.log"; then avd_expected_abi_observed=true; fi
  if [[ -s "$ANDROID_AVD_HOME/composer-trial.ini" ]]; then avd_ini_created=true; fi
  if [[ -s "$ANDROID_AVD_HOME/composer-trial.avd/config.ini" ]]; then avd_config_created=true; fi
}
record_avd_failure() {
  avd_create_cause="$(classify_avd_failure "$scratch/sdk-command.log")"
  if timeout 20 "$avdmanager" list target -c > "$scratch/avd-targets.log" 2>&1; then
    avd_target_query_ok=true
    if grep -Fxq android-35 "$scratch/avd-targets.log"; then avd_android35_target_listed=true; fi
  fi
  if timeout 20 "$sdkmanager" --sdk_root="$ANDROID_HOME" --list_installed \
      > "$scratch/sdk-installed.log" 2>&1; then
    sdk_installed_query_ok=true
    if registered_sdk_package "$image_tag" 9 "$scratch/sdk-installed.log"; then
      sdk_image_registered=true
    fi
  fi
}

stage=sdk-cmdline-tools-version
sdk_executable=avdmanager
runner_cmdline="$(realpath "$runner_sdk/cmdline-tools/latest")"
grep -E '^Pkg.Revision[[:space:]]*=[[:space:]]*12\.0$' "$runner_cmdline/source.properties" >/dev/null
stage=sdk-cmdline-tools-layout
mkdir -p "$ANDROID_HOME/cmdline-tools"
cmdline="$ANDROID_HOME/cmdline-tools/latest"
cp -a -- "$runner_cmdline" "$cmdline"
cmp -s "$runner_cmdline/source.properties" "$cmdline/source.properties"
grep -E '^Pkg.Revision[[:space:]]*=[[:space:]]*12\.0$' "$cmdline/source.properties" >/dev/null
avdmanager="$cmdline/bin/avdmanager"
sdkmanager="$cmdline/bin/sdkmanager"
[[ "$(realpath "$avdmanager")" == "$(realpath "$ANDROID_HOME")/cmdline-tools/latest/bin/avdmanager" &&
   "$(realpath "$sdkmanager")" == "$(realpath "$ANDROID_HOME")/cmdline-tools/latest/bin/sdkmanager" ]]
stage=sdk-cmdline-tools-executable
sdk_run "$avdmanager" list device -c
grep -Fxq 'pixel_6' "$scratch/sdk-command.log"
avd_device_listed=true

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

stage=sdk-emulator-stable-catalog
sdk_executable=sdkmanager
curl --silent --show-error --fail --proto '=https' --max-time 30 --max-filesize 2097152 \
  'https://dl.google.com/android/repository/repository2-1.xml' -o "$scratch/emulator-catalog.xml"
verify_emulator_catalog "$scratch/emulator-catalog.xml"
emulator_stable_catalog_verified=true
stage=sdk-emulator-stable-offer
sdk_run timeout 90 "$sdkmanager" --sdk_root="$ANDROID_HOME" --channel=0 --list
registered_sdk_package emulator 37.3.10 "$scratch/sdk-command.log"
emulator_stable_offer_verified=true

stage=sdk-emulator-existing-license
runner_license="$runner_sdk/licenses/android-sdk-license"
scratch_license="$ANDROID_HOME/licenses/android-sdk-license"
[[ -s "$runner_license" && -s "$scratch_license" ]]
cmp -s "$runner_license" "$scratch_license"
stage=sdk-emulator-install
sdk_run timeout 360 "$sdkmanager" --sdk_root="$ANDROID_HOME" --channel=0 --install emulator </dev/null
cmp -s "$runner_license" "$scratch_license"
emulator_license_unchanged=true

stage=sdk-avd-emulator-registration
sdk_run timeout 20 "$sdkmanager" --sdk_root="$ANDROID_HOME" --list_installed
emulator_installed_query_ok=true
if registered_sdk_package emulator 37.3.10 "$scratch/sdk-command.log"; then
  emulator_exact_registered=true
else
  avd_create_cause=emulator-package-unavailable
  exit 1
fi
stage=sdk-emulator-loader
sdk_executable=emulator
check_loader "$ANDROID_HOME/emulator/emulator"
stage=sdk-emulator-version
sdk_run "$ANDROID_HOME/emulator/emulator" -version
grep -Eq 'Android emulator version 37\.3\.10(\.0)?([[:space:]]|$)' "$scratch/sdk-command.log"
stage=sdk-emulator-acceleration
sdk_run "$ANDROID_HOME/emulator/emulator" -accel-check
grep -qi 'KVM.*usable' "$scratch/sdk-command.log"

hardware_definitions="$ANDROID_HOME/emulator/lib/hardware-properties.ini"
if [[ -f "$hardware_definitions" && -r "$hardware_definitions" && -s "$hardware_definitions" ]]; then
  emulator_hardware_readable=true
fi
stage=sdk-avd-hardware-definitions
sdk_executable=avdmanager
if [[ "$emulator_hardware_readable" != true ]]; then
  avd_create_cause=emulator-hardware-definitions
  exit 1
fi

stage=sdk-system-image
sdk_executable=
image_path="$ANDROID_HOME/system-images/android-35/google_apis_playstore"
fetch_zip sys-img/google_apis_playstore/x86_64-35_r09.zip 2f0054868e6aab3c098acd3decba17a82aed4176 "$image_path" 1762061559
export PATH="$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH"
tr -d '\r' < "$image_path/x86_64/source.properties" | grep -E '^Pkg.Revision[[:space:]]*=[[:space:]]*9$' >/dev/null
if [[ -f "$image_path/x86_64/package.xml" ]]; then image_package_xml_present=true; fi
if grep -Fq 'com.android.sdkmanager.toolsdir=' "$avdmanager"; then
  avd_launcher_declares_sdk_root=true
  launcher_sdk="$(realpath "$(dirname "$(realpath "$avdmanager")")/../../..")"
  if [[ "$launcher_sdk" == "$(realpath "$ANDROID_HOME")" ]]; then avd_launcher_root_matches_image=true; fi
fi
stage=sdk-avd-create
sdk_executable=avdmanager
if sdk_run "$avdmanager" create avd --name composer-trial --package "$image_tag" --device pixel_6 <<< 'no'; then
  avd_create_cause=none
  record_avd_creation_markers
else
  result=$?
  record_avd_creation_markers
  record_avd_failure
  exit "$result"
fi
stage=sdk-avd-generated-files
[[ "$avd_ini_created" == true && "$avd_config_created" == true ]]
stage=avd-create-complete
if [[ "$mode" == --avd-create-only ]]; then exit 0; fi

stage=composer-product-identity
[[ "$(git rev-parse "$product_source^{tree}")" == "$product_tree" ]]
[[ "$(git rev-parse "$product_source:frontend/package-lock.json")" == 850bda6a9dcc7584db1096c8561741cc4796b645 ]]
[[ "$(git rev-parse "$product_source:package-lock.json")" == a93b117d3e3995f3446d6937ff0d0f7c66d616f2 ]]
product_path="$scratch/product"
git worktree add --detach "$product_path" "$product_source"
stage=composer-product-build
(
  cd "$product_path"
  [[ "$(node --version)" == v26.15.1 ]]
  npm install --global npm@11.17.0 --ignore-scripts --no-audit --no-fund
  bash scripts/ci/npm-ci-retry.sh .
  bash scripts/ci/npm-ci-retry.sh frontend
  NG_BUILD_MAX_WORKERS=1 npm --prefix frontend run build
  npm --prefix frontend run analyze:bundle
  [[ "$(git rev-parse HEAD)" == "$product_source" && -z "$(git status --porcelain)" ]]
)
artifact="$product_path/frontend/dist/coglatas-web"
(cd "$artifact" && find . -type f -print0 | sort -z | xargs -0 sha256sum) > "$scratch/composer-assets.sha256"
artifact_inventory_sha="$(sha256sum "$scratch/composer-assets.sha256" | cut -d ' ' -f 1)"
artifact_index_sha="$(sha256sum "$artifact/index.html" | cut -d ' ' -f 1)"
if [[ "$mode" == --native-webview ]]; then
  stage=webview-apk-build
  apk="$(ANDROID_HOME="$runner_sdk" JAVA_HOME="${JAVA_HOME_17_X64:-${JAVA_HOME:-}}" \
    bash scripts/ci/android-webview-trial/build-apk.sh "$scratch")"
  [[ "$apk" == "$scratch"/coglatas-webview-apk.*/coglatas-webview-trial.apk && -s "$apk" && ! -L "$apk" ]]
  cp -- "$apk" "$scratch/coglatas-webview-trial.apk"
  webview_apk_sha="$(sha256sum "$scratch/coglatas-webview-trial.apk" | cut -d ' ' -f 1)"
  sed -E 's/^([0-9a-f]{64}  )\.\//\1/' "$scratch/composer-assets.sha256" > "$scratch/webview-assets.sha256"
  jq -n --arg headSha "$product_source" --arg tree "$product_tree" --arg artifact "$artifact" \
    --arg indexHash "$artifact_index_sha" --arg inventoryHash "$(sha256sum "$scratch/webview-assets.sha256" | cut -d ' ' -f 1)" \
    '{headSha:$headSha,tree:$tree,artifact:$artifact,indexHash:$indexHash,inventoryHash:$inventoryHash}' \
    > "$scratch/webview-product.json"
fi
stage=composer-isolation
trial="$PWD/scripts/ci/run-android-composer-isolated.sh"
mkdir -p "$scratch/browser-home" "$scratch/browser-tmp"
host_namespace="$(readlink /proc/self/ns/net)"
timeout --kill-after=20 480 sudo -n -- /usr/bin/env -i /usr/bin/unshare --net --fork --kill-child=TERM /bin/bash -c '
  set -euo pipefail
  /usr/sbin/ip link set dev lo up
  uid=$1 gid=$2; shift 2
  exec /usr/bin/setpriv --reuid "$uid" --regid "$gid" --clear-groups --inh-caps=-all \
    --ambient-caps=-all --bounding-set=-all --no-new-privs /usr/bin/env -i "$@"
' bootstrap "$UID" "$(id -g)" "PATH=$PATH" "HOME=$scratch/browser-home" "TMPDIR=$scratch/browser-tmp" \
  "ANDROID_HOME=$ANDROID_HOME" "ANDROID_SDK_ROOT=$ANDROID_HOME" \
  "ANDROID_USER_HOME=$ANDROID_USER_HOME" "ANDROID_AVD_HOME=$ANDROID_AVD_HOME" \
  /bin/bash "$trial" "$scratch" "$product_path" "$host_namespace" "$artifact_index_sha" "$mode"
stage=composer-replay-complete
