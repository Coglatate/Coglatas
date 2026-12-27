# Disposable Android system WebView probe

This standalone probe hosts the exact synthetic DM route in the stock Android
system WebView. It uses the normal IME with an API 35 edge-to-edge Activity,
`adjustResize`, and root padding for the union of system bars, display cutout,
and IME insets. Geometry observed in this Activity includes that host policy.
Record results as embedded Android WebView evidence, separately from Chrome,
WebKit and physical-device coverage.

Build into an owned disposable directory on Linux with an existing Android
API 35, Build Tools 35.0.1 and JDK 17 selected through `ANDROID_HOME` and
`JAVA_HOME`.

```bash
bash scripts/ci/android-webview-trial/build-apk.sh "$owned_scratch"
```

The builder links, dexes, aligns, signs and verifies an APK. Its only standard
output is the absolute path to `coglatas-webview-trial.apk`; test certificate
metadata and APK SHA-256 go to standard error. Each build creates its own
disposable signing key and removes the keystore on ordinary exit. Keep the
entire output in scratch. The builder needs no network, Gradle, account,
license operation, or device.

The separate runtime owner must use the existing loopback-only guest network
isolation and audited fixture host. Use port 4173 in the existing reverse
forward and keep it bound to `127.0.0.1` on the host. Run
`adb shell am instrument -w -r org.coglatas.trial.webview/.ComposerInstrumentation`
in the fresh disposable, account-free API 35 AVD. The instrumentation starts the
owned Activity, which always opens
`http://127.0.0.1:4173/app/dm/mobile-dm-1`; it ignores intent data. The
terminal result reports the stock provider and fixed input and recovery flags.
Verify the provider against Android's selected WebView package and verify the
accepted fixture message in a separate receipt. The native automation joins the
exact rendered composer to one editable native control using read-only DOM and
physical screen bounds. It verifies real focus, exact draft values and browser
recovery. It scopes taps to the owned Activity and the stock keyboard and checks
that Send fits the usable native window with the software keyboard visible.

The Activity has no JavaScript bridge, backup, cookies, DOM storage, or saved
view state. The page runs its own JavaScript. It uses the product's Japanese
locale fallback when browser storage is unavailable. Android cleartext is
allowed only for the loopback host. The browser callbacks restrict document
navigation and initial resource URLs; the isolated network is still required
because WebView resource interception does not cover redirected subresources.
Discard the AVD after the probe to remove WebView's internal profile and the
installed scratch package.

[Android edge-to-edge layout](https://developer.android.com/develop/ui/views/layout/edge-to-edge) ·
[Android network security configuration](https://developer.android.com/privacy-and-security/security-config) ·
[WebView request interception](https://developer.android.com/reference/android/webkit/WebViewClient#shouldInterceptRequest(android.webkit.WebView,%20android.webkit.WebResourceRequest))
