package org.coglatas.trial.webview;

import android.accessibilityservice.AccessibilityServiceInfo;
import android.app.Activity;
import android.app.Instrumentation;
import android.app.UiAutomation;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.graphics.Insets;
import android.graphics.Rect;
import android.os.Bundle;
import android.os.SystemClock;
import android.provider.Settings;
import android.view.Display;
import android.view.InputDevice;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.WindowInsets;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;
import android.webkit.WebView;

import java.util.ArrayDeque;

/** Instrumentation for one owned emulator, Activity and stock IME. */
public final class ComposerInstrumentation extends Instrumentation {
    private static final String APP = "org.coglatas.trial.webview";
    private static final String GBOARD = "com.google.android.inputmethod.latin";
    private static final String GBOARD_COMPONENT = GBOARD + "/com.android.inputmethod.latin.LatinIME";
    private static final String HINT_EN = "Message Enter a message";
    private static final String HINT_JA = "メッセージ 本文を入力";
    private static final String DESCRIPTION_EN =
            "Enter to send · Shift+Enter for a new line · No sending during IME composition";
    private static final String DESCRIPTION_JA = "Enterで送信 · Shift+Enterで改行 · IME変換中は送信されません";
    private static final long WAIT_MS = 10_000;
    private static final int MAX_NODES = 2_048;
    private static final String[] FLAGS = {
        "providerVerified", "initialImeHidden", "draftHintMatched", "draftResourceMatched",
        "draftTapped", "imeVisible", "softwareKeyTapped", "letterObserved",
        "imeVisibleAtSend", "sendTapped", "imeDismissed", "draftRecovered"
    };

    private enum Target { DRAFT_EMPTY, DRAFT_TYPED, KEY, SEND }

    private static final class NativeTarget {
        final Rect bounds;
        final boolean english;
        final boolean resourceMatched;
        final boolean valueMatches;

        NativeTarget(Rect bounds, boolean english, boolean resourceMatched, boolean valueMatches) {
            this.bounds = bounds;
            this.english = english;
            this.resourceMatched = resourceMatched;
            this.valueMatches = valueMatches;
        }
    }

    private static final class Viewport {
        final Rect usable;
        final boolean imeVisible;

        Viewport(Rect usable, boolean imeVisible) {
            this.usable = usable;
            this.imeVisible = imeVisible;
        }
    }

    private static final class TrialFailure extends RuntimeException {
        final String reason;

        TrialFailure(String reason) {
            this.reason = reason;
        }
    }

    private ComposerActivity activity;
    private UiAutomation automation;
    private String stage = "launch";
    private boolean english;
    private boolean localeKnown;

    @Override
    public void onCreate(Bundle arguments) {
        super.onCreate(arguments);
        start();
    }

    @Override
    public void onStart() {
        Bundle result = new Bundle();
        for (String flag : FLAGS) result.putBoolean(flag, false);
        result.putString("providerPackage", "");
        result.putString("providerVersion", "");
        result.putString("error", "none");
        int resultCode = Activity.RESULT_CANCELED;
        try {
            verifyComposer(result);
            stage = "complete";
            resultCode = Activity.RESULT_OK;
        } catch (TrialFailure failure) {
            result.putString("error", failure.reason);
        } catch (RuntimeException failure) {
            result.putString("error", "platform-exception");
        }
        result.putString("stage", stage);
        finish(resultCode, result);
    }

    private void verifyComposer(Bundle result) {
        require(APP.equals(getTargetContext().getPackageName()), "wrong-target");
        Intent launch = new Intent(getTargetContext(), ComposerActivity.class);
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        activity = (ComposerActivity) startActivitySync(launch);
        stage = "provider";
        PackageInfo provider = WebView.getCurrentWebViewPackage();
        require(provider != null && ("com.google.android.webview".equals(provider.packageName)
                || "com.android.webview".equals(provider.packageName))
                && provider.versionName != null && provider.versionName.matches("[0-9]+(\\.[0-9]+){3}"),
                "provider-unverified");
        result.putString("providerPackage", provider.packageName);
        result.putString("providerVersion", provider.versionName);
        require("com.google.android.webview".equals(provider.packageName)
                && "124.0.6367.219".equals(provider.versionName), "provider-mismatch");
        result.putBoolean("providerVerified", true);

        stage = "initial-ime";
        require(GBOARD_COMPONENT.equals(Settings.Secure.getString(getTargetContext().getContentResolver(),
                Settings.Secure.DEFAULT_INPUT_METHOD)), "ime-provider-mismatch");
        automation = getUiAutomation(UiAutomation.FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES);
        AccessibilityServiceInfo service = automation.getServiceInfo();
        service.flags |= AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS
                | AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS;
        automation.setServiceInfo(service);
        awaitIme(false);
        result.putBoolean("initialImeHidden", true);

        stage = "initial-draft";
        NativeTarget draft = awaitTarget(Target.DRAFT_EMPTY, false);
        english = draft.english;
        localeKnown = true;
        result.putBoolean("draftHintMatched", true);
        result.putBoolean("draftResourceMatched", draft.resourceMatched);
        stage = "draft-tap";
        tap(draft);
        result.putBoolean("draftTapped", true);

        stage = "native-ime";
        awaitIme(true);
        result.putBoolean("imeVisible", true);
        stage = "native-key";
        tap(awaitTarget(Target.KEY, true));
        result.putBoolean("softwareKeyTapped", true);
        stage = "typed-draft";
        awaitTarget(Target.DRAFT_TYPED, true);
        result.putBoolean("letterObserved", true);

        stage = "native-send";
        NativeTarget send = awaitTarget(Target.SEND, true);
        Viewport viewport = readViewport();
        require(viewport != null && viewport.imeVisible && viewport.usable.contains(send.bounds), "ime-or-send-unavailable");
        result.putBoolean("imeVisibleAtSend", true);
        tap(send);
        result.putBoolean("sendTapped", true);

        stage = "recovery";
        viewport = readViewport();
        require(viewport != null, "ime-insets-unavailable");
        if (viewport.imeVisible) {
            long now = SystemClock.uptimeMillis();
            require(automation.injectInputEvent(new KeyEvent(now, now, KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_BACK, 0), true)
                    && automation.injectInputEvent(new KeyEvent(now, SystemClock.uptimeMillis(),
                            KeyEvent.ACTION_UP, KeyEvent.KEYCODE_BACK, 0), true), "native-back-rejected");
        }
        awaitIme(false);
        result.putBoolean("imeDismissed", true);
        awaitTarget(Target.DRAFT_EMPTY, false);
        result.putBoolean("draftRecovered", true);
    }

    private Viewport readViewport() {
        final Viewport[] viewport = new Viewport[1];
        runOnMainSync(new Runnable() {
            @Override
            public void run() {
                if (activity.isFinishing() || activity.isDestroyed() || !activity.hasWindowFocus()) return;
                WindowInsets insets = activity.getWindow().getDecorView().getRootWindowInsets();
                if (insets == null) return;
                Insets occupied = insets.getInsets(
                        WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                Rect usable = new Rect(activity.getWindowManager().getCurrentWindowMetrics().getBounds());
                usable.inset(occupied.left, occupied.top, occupied.right, occupied.bottom);
                if (!usable.isEmpty()) viewport[0] = new Viewport(usable, insets.isVisible(WindowInsets.Type.ime()));
            }
        });
        return viewport[0];
    }

    private void awaitIme(boolean visible) {
        long deadline = SystemClock.uptimeMillis() + WAIT_MS;
        do {
            Viewport viewport = readViewport();
            if (viewport != null && viewport.imeVisible == visible) return;
            SystemClock.sleep(200);
        } while (SystemClock.uptimeMillis() < deadline);
        throw new TrialFailure("ime-state-unavailable");
    }

    private NativeTarget awaitTarget(Target target, boolean imeVisible) {
        long deadline = SystemClock.uptimeMillis() + WAIT_MS;
        do {
            Viewport viewport = readViewport();
            if (viewport != null && viewport.imeVisible == imeVisible) {
                NativeTarget match = findUniqueTarget(target, viewport);
                if (match != null) return match;
            }
            SystemClock.sleep(200);
        } while (SystemClock.uptimeMillis() < deadline);
        throw new TrialFailure("unique-native-target-unavailable");
    }

    private NativeTarget findUniqueTarget(Target target, Viewport viewport) {
        boolean keyboard = target == Target.KEY;
        String packageName = keyboard ? GBOARD : APP;
        int windowType = keyboard ? AccessibilityWindowInfo.TYPE_INPUT_METHOD : AccessibilityWindowInfo.TYPE_APPLICATION;
        NativeTarget match = null;
        int visited = 0;
        for (AccessibilityWindowInfo window : automation.getWindows()) {
            if (window.getType() != windowType || window.getDisplayId() != Display.DEFAULT_DISPLAY) continue;
            AccessibilityNodeInfo root = window.getRoot();
            if (root == null || !equal(packageName, root.getPackageName())) continue;
            Rect windowBounds = new Rect();
            window.getBoundsInScreen(windowBounds);
            if (windowBounds.isEmpty() || (!keyboard && !windowBounds.intersect(viewport.usable))) continue;
            ArrayDeque<AccessibilityNodeInfo> nodes = new ArrayDeque<>();
            nodes.add(root);
            while (!nodes.isEmpty()) {
                if (++visited > MAX_NODES) return null;
                AccessibilityNodeInfo node = nodes.remove();
                if (!equal(packageName, node.getPackageName())) continue;
                NativeTarget candidate = matchNode(target, node, windowBounds);
                if (candidate != null) {
                    if (match != null) return null;
                    match = candidate;
                }
                for (int i = 0; i < node.getChildCount(); i++) {
                    if (visited + nodes.size() >= MAX_NODES) return null;
                    AccessibilityNodeInfo child = node.getChild(i);
                    if (child != null) nodes.add(child);
                }
            }
        }
        return match != null && match.valueMatches ? match : null;
    }

    private NativeTarget matchNode(Target target, AccessibilityNodeInfo node, Rect windowBounds) {
        if (!node.isVisibleToUser() || !node.isEnabled()) return null;
        Rect bounds = new Rect();
        node.getBoundsInScreen(bounds);
        if (bounds.isEmpty() || !windowBounds.contains(bounds)) return null;
        if (target == Target.KEY) {
            return node.isClickable() && (named(node, "A") || named(node, "a"))
                    ? new NativeTarget(bounds, false, false, true) : null;
        }
        if (target == Target.SEND) {
            return equal("android.widget.Button", node.getClassName()) && node.isClickable()
                    && named(node, english ? "Send" : "送信") ? new NativeTarget(bounds, english, false, true) : null;
        }
        if (!equal("android.widget.EditText", node.getClassName()) || !node.isEditable()) return null;
        CharSequence hint = node.getHintText();
        boolean hintEn = equal(HINT_EN, hint) || equal(HINT_EN + " " + DESCRIPTION_EN, hint);
        boolean hintJa = equal(HINT_JA, hint) || equal(HINT_JA + " " + DESCRIPTION_JA, hint);
        if ((!hintEn && !hintJa) || (localeKnown && english != hintEn)) return null;
        String id = node.getViewIdResourceName();
        if (id != null && !id.isEmpty() && !"message-draft".equals(id)) return null;
        CharSequence value = node.getText();
        boolean valueMatches = target == Target.DRAFT_EMPTY ? value == null || value.length() == 0
                : equal("A", value) || equal("a", value);
        return new NativeTarget(bounds, hintEn, "message-draft".equals(id), valueMatches);
    }

    private static boolean named(AccessibilityNodeInfo node, String value) {
        return equal(value, node.getText()) || equal(value, node.getContentDescription());
    }

    private static boolean equal(String expected, CharSequence actual) {
        return actual != null && expected.contentEquals(actual);
    }

    private void tap(NativeTarget target) {
        long now = SystemClock.uptimeMillis();
        touch(now, MotionEvent.ACTION_DOWN, target);
        touch(now, MotionEvent.ACTION_UP, target);
    }

    private void touch(long downTime, int action, NativeTarget target) {
        MotionEvent event = MotionEvent.obtain(downTime, SystemClock.uptimeMillis(), action,
                target.bounds.exactCenterX(), target.bounds.exactCenterY(), 0);
        try {
            event.setSource(InputDevice.SOURCE_TOUCHSCREEN);
            require(automation.injectInputEvent(event, true), "native-tap-rejected");
        } finally {
            event.recycle();
        }
    }

    private static void require(boolean accepted, String reason) {
        if (!accepted) throw new TrialFailure(reason);
    }
}
