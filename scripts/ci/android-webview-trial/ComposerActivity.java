package org.coglatas.trial.webview;

import android.app.Activity;
import android.content.pm.PackageInfo;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Bundle;
import android.util.Log;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import java.io.ByteArrayInputStream;
import java.util.Collections;

/** Disposable host for the loopback-only synthetic DM fixture. */
public final class ComposerActivity extends Activity {
    private static final String TAG = "CoglatasWebViewTrial";
    private static final String HOST = "127.0.0.1";
    private static final int PORT = 4173;
    static final String ROUTE = "http://" + HOST + ":" + PORT + "/app/dm/mobile-dm-1";
    private FrameLayout root;
    private WebView webView;

    WebView trialWebView() {
        return webView;
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setDecorFitsSystemWindows(false);
        root = new FrameLayout(this);
        root.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        root.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
            @Override
            public WindowInsets onApplyWindowInsets(View view, WindowInsets insets) {
                Insets occupied = insets.getInsets(
                        WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                view.setPadding(occupied.left, occupied.top, occupied.right, occupied.bottom);
                return WindowInsets.CONSUMED;
            }
        });
        setContentView(root);
        root.requestApplyInsets();

        webView = new WebView(this);
        PackageInfo provider = WebView.getCurrentWebViewPackage();
        if (provider == null || provider.packageName == null || provider.versionName == null
                || !provider.packageName.matches("[A-Za-z0-9]+(\\.[A-Za-z0-9_]+)+")
                || !provider.versionName.matches("[0-9]+(\\.[0-9]+){3}")) {
            Log.e(TAG, "provider-unverified");
            finish();
            return;
        }
        Log.i(TAG, "provider=" + provider.packageName + " version=" + provider.versionName);

        CookieManager.getInstance().setAcceptCookie(false);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        webView.setSaveEnabled(false);
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !request.isForMainFrame() || !isFixtureDocument(request);
            }

            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                if (!ROUTE.equals(url)) {
                    view.stopLoading();
                    finish();
                }
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                if (request.isForMainFrame() ? isFixtureDocument(request) : isFixtureOrigin(request.getUrl())) {
                    return null;
                }
                return new WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden",
                        Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
            }
        });
        root.addView(webView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        webView.loadUrl(ROUTE);
    }

    private static boolean isFixtureDocument(WebResourceRequest request) {
        return "GET".equals(request.getMethod()) && ROUTE.equals(request.getUrl().toString());
    }

    private static boolean isFixtureOrigin(Uri url) {
        return "http".equals(url.getScheme()) && HOST.equals(url.getHost())
                && url.getPort() == PORT && url.getUserInfo() == null;
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.stopLoading();
            root.removeView(webView);
            webView.clearHistory();
            webView.clearCache(true);
            webView.destroy();
        }
        super.onDestroy();
    }
}
