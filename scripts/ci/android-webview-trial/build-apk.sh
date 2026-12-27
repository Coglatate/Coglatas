#!/usr/bin/env bash
set -euo pipefail

fail() { printf '%s\n' "$1" >&2; exit 1; }
[[ $# == 1 && -d "$1" ]] || fail 'Supply an existing disposable output directory.'
exec 3>&1 1>&2
[[ "$(uname -s)" == Linux ]] || fail 'The APK build requires the stock Linux Android SDK and JDK.'
[[ -n "${ANDROID_HOME:-}" && -n "${JAVA_HOME:-}" ]] || fail 'Set ANDROID_HOME and JAVA_HOME to existing SDK and JDK installations.'
source_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
sdk_tools="$ANDROID_HOME/build-tools/35.0.1"
platform="$ANDROID_HOME/platforms/android-35"
jdk="$JAVA_HOME/bin"
grep -Eq '^AndroidVersion\.ApiLevel[[:space:]]*=[[:space:]]*35[[:space:]]*$' "$platform/source.properties" &&
  [[ -r "$platform/android.jar" ]] || fail 'Installed Android API 35 is required.'
grep -Eq '^Pkg\.Revision[[:space:]]*=[[:space:]]*35\.0\.1[[:space:]]*$' "$sdk_tools/source.properties" ||
  fail 'Installed Android Build Tools 35.0.1 are required.'
grep -Eq '^JAVA_VERSION="17(\.[0-9]+)*([+-][A-Za-z0-9.-]+)?"$' "$JAVA_HOME/release" || fail 'Installed JDK 17 is required.'
for tool in "$sdk_tools"/{aapt2,d8,zipalign,apksigner} "$jdk"/{java,javac,jar,keytool}; do
  [[ -f "$tool" && -x "$tool" ]] || fail 'A required executable is unavailable.'
done

umask 077
scratch="$(cd -- "$1" && pwd -P)"
output="$(mktemp -d "$scratch/coglatas-webview-apk.XXXXXXXX")"
key="$output/trial.p12"
apk="$output/coglatas-webview-trial.apk"
trap 'rm -f -- "$key"; unset WEBVIEW_TRIAL_KEY_PASSWORD' EXIT
export PATH="$jdk:$PATH"
WEBVIEW_TRIAL_KEY_PASSWORD="$(od -An -N24 -tx1 /dev/urandom | tr -d '[:space:]')"
[[ "$WEBVIEW_TRIAL_KEY_PASSWORD" =~ ^[a-f0-9]{48}$ ]] || fail 'Ephemeral signing password could not be created.'
export WEBVIEW_TRIAL_KEY_PASSWORD

mkdir -- "$output/classes" "$output/dex"
"$sdk_tools/aapt2" compile --dir "$source_dir/res" -o "$output/resources.zip"
"$sdk_tools/aapt2" link -I "$platform/android.jar" --manifest "$source_dir/AndroidManifest.xml" \
  -o "$output/unsigned.apk" "$output/resources.zip"
"$jdk/javac" -encoding UTF-8 -source 8 -target 8 -bootclasspath "$platform/android.jar" \
  -d "$output/classes" "$source_dir/ComposerActivity.java" "$source_dir/ComposerInstrumentation.java"
"$jdk/jar" --create --file "$output/classes.jar" -C "$output/classes" .
"$sdk_tools/d8" --lib "$platform/android.jar" --min-api 35 --output "$output/dex" "$output/classes.jar"
"$jdk/jar" --update --file "$output/unsigned.apk" -C "$output/dex" classes.dex
"$sdk_tools/zipalign" -f 4 "$output/unsigned.apk" "$output/aligned.apk"
"$jdk/keytool" -genkeypair -noprompt -storetype PKCS12 -keystore "$key" \
  -storepass:env WEBVIEW_TRIAL_KEY_PASSWORD -alias coglatas-test -keyalg RSA -keysize 2048 \
  -validity 2 -dname 'CN=Coglatas disposable WebView test'
"$sdk_tools/apksigner" sign --ks "$key" --ks-key-alias coglatas-test \
  --ks-pass env:WEBVIEW_TRIAL_KEY_PASSWORD --out "$apk" "$output/aligned.apk"
"$sdk_tools/zipalign" -c 4 "$apk"
"$sdk_tools/apksigner" verify --print-certs "$apk"
sha256sum -- "$apk"
printf '%s\n' "$apk" >&3
