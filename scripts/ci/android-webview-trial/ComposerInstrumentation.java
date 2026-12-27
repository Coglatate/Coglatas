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
import android.webkit.ValueCallback;
import android.webkit.WebView;

import org.json.JSONException;
import org.json.JSONObject;
import org.json.JSONTokener;

import java.util.ArrayDeque;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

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
    private static final String DRAFT_QUERY =
            "(function(x,y){"
            + "if(window!==window.top||location.href!==" + JSONObject.quote(ComposerActivity.ROUTE)
            + "||document.visibilityState!=='visible')return null;"
            + "const nodes=document.querySelectorAll('#message-draft');"
            + "if(nodes.length!==1)return null;const d=nodes[0];"
            + "if(!(d instanceof HTMLTextAreaElement)||d.dataset.testid!=='message-draft'"
            + "||d.matches(':disabled')||d.readOnly)return null;"
            + "const label=document.querySelector('label[for=message-draft] > span');"
            + "const name=label?.textContent.trim();"
            + "const en=name==='Message'&&d.placeholder==='Enter a message';"
            + "const ja=name==='メッセージ'&&d.placeholder==='本文を入力';"
            + "if(!en&&!ja)return null;"
            + "const r=d.getBoundingClientRect(),v=visualViewport,s=getComputedStyle(d);"
            + "if(!v||s.visibility!=='visible'||Number(s.opacity)<=0||!r.width||!r.height)return null;"
            + "const hit=document.elementFromPoint(x===null?(r.left+r.right)/2:x,y===null?(r.top+r.bottom)/2:y);"
            + "if(hit!==d)return null;"
            + "return JSON.stringify({left:r.left,top:r.top,right:r.right,bottom:r.bottom,"
            + "width:v.width,height:v.height,scale:v.scale,offsetLeft:v.offsetLeft,offsetTop:v.offsetTop,"
            + "density:devicePixelRatio,english:en,focused:document.activeElement===d,"
            + "value:d.value===''?'empty':d.value==='A'?'upper-a':d.value==='a'?'lower-a':'other'});})";
    private static final long WAIT_MS = 10_000;
    private static final long DOM_WAIT_MS = 1_200;
    private static final int EDGE_TOLERANCE = 4;
    private static final int MAX_NODES = 2_048;
    private static final String[] FLAGS = {
        "providerVerified", "initialImeHidden", "draftHintMatched", "draftResourceMatched",
        "draftDomMatched", "draftFocusConfirmed",
        "draftTapped", "imeVisible", "softwareKeyTapped", "letterObserved",
        "imeVisibleAtSend", "sendTapped", "draftClearedBeforeBack", "imeDismissed", "draftRecovered",
        "recoveryBeforeGboardWindow", "recoveryLastGboardWindow"
    };

    private enum Target { DRAFT_EMPTY, DRAFT_TYPED, KEY, SEND }

    private static final class NativeTarget {
        final Rect bounds;
        final boolean hintMatched;
        final boolean resourceMatched;
        final boolean valueMatches;

        NativeTarget(Rect bounds, boolean hintMatched, boolean resourceMatched, boolean valueMatches) {
            this.bounds = bounds;
            this.hintMatched = hintMatched;
            this.resourceMatched = resourceMatched;
            this.valueMatches = valueMatches;
        }
    }

    private static final class DomDraft {
        final Rect viewBounds;
        final Rect targetBounds;
        final double density;
        final boolean english;
        final boolean focused;
        final String value;

        DomDraft(Rect viewBounds, Rect targetBounds, double density,
                boolean english, boolean focused, String value) {
            this.viewBounds = viewBounds;
            this.targetBounds = targetBounds;
            this.density = density;
            this.english = english;
            this.focused = focused;
            this.value = value;
        }

        boolean agrees(DomDraft other) {
            return other != null && viewBounds.equals(other.viewBounds) && targetBounds.equals(other.targetBounds)
                    && density == other.density && english == other.english && focused == other.focused
                    && value.equals(other.value);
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

    private static final class ActivityViewport {
        final String state;
        final Viewport viewport;

        ActivityViewport(String state, Viewport viewport) {
            this.state = state;
            this.viewport = viewport;
        }
    }

    private static final class RecoverySample {
        final ActivityViewport activity;
        final Integer gboardWindowId;

        RecoverySample(ActivityViewport activity, Integer gboardWindowId) {
            this.activity = activity;
            this.gboardWindowId = gboardWindowId;
        }

        boolean agrees(RecoverySample other) {
            Viewport first = activity.viewport;
            Viewport second = other.activity.viewport;
            return first != null && second != null && first.imeVisible == second.imeVisible
                    && first.usable.equals(second.usable)
                    && (!first.imeVisible || (gboardWindowId != null && gboardWindowId.equals(other.gboardWindowId)));
        }
    }

    private static final class DraftCheck {
        final NativeTarget target;
        final String failure;

        DraftCheck(NativeTarget target, String failure) {
            this.target = target;
            this.failure = failure;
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
        result.putString("recoveryBack", "not-attempted");
        result.putString("recoveryBeforeActivity", "unobserved");
        result.putString("recoveryLastActivity", "unobserved");
        result.putString("recoveryBeforeIme", "unknown");
        result.putString("recoveryLastIme", "unknown");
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
        NativeTarget draft = awaitDraft(Target.DRAFT_EMPTY, false);
        result.putBoolean("draftDomMatched", true);
        result.putBoolean("draftHintMatched", draft.hintMatched);
        result.putBoolean("draftResourceMatched", draft.resourceMatched);
        stage = "draft-tap";
        tap(draft);
        result.putBoolean("draftTapped", true);

        stage = "native-ime";
        awaitIme(true);
        result.putBoolean("imeVisible", true);
        stage = "draft-focus";
        awaitDraft(Target.DRAFT_EMPTY, true);
        result.putBoolean("draftFocusConfirmed", true);
        stage = "native-key";
        tap(awaitTarget(Target.KEY, true));
        result.putBoolean("softwareKeyTapped", true);
        stage = "typed-draft";
        awaitDraft(Target.DRAFT_TYPED, true);
        result.putBoolean("letterObserved", true);

        stage = "native-send";
        NativeTarget send = awaitTarget(Target.SEND, true);
        Viewport viewport = readViewport();
        require(viewport != null && viewport.imeVisible && viewport.usable.contains(send.bounds), "ime-or-send-unavailable");
        result.putBoolean("imeVisibleAtSend", true);
        tap(send);
        result.putBoolean("sendTapped", true);
        recoverAfterSend(result);
    }

    private void recoverAfterSend(Bundle result) {
        stage = "recovery-clear";
        RecoverySample cleared = awaitClearedRecovery(result, false);
        stage = "recovery-back";
        RecoverySample immediate = sampleRecovery(result, false);
        require(immediate.activity.viewport != null, "recovery-back-state-unavailable");
        if (!immediate.activity.viewport.imeVisible) {
            result.putString("recoveryBack", "not-needed");
        } else {
            require(cleared.agrees(immediate), "recovery-back-state-changed");
            long now = SystemClock.uptimeMillis();
            boolean submitted = automation.injectInputEvent(
                    new KeyEvent(now, now, KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_BACK, 0), true)
                    && automation.injectInputEvent(new KeyEvent(now, SystemClock.uptimeMillis(),
                            KeyEvent.ACTION_UP, KeyEvent.KEYCODE_BACK, 0), true);
            result.putString("recoveryBack", submitted ? "submitted" : "rejected");
            require(submitted, "native-back-rejected");
        }
        stage = "recovery-verify";
        awaitClearedRecovery(result, true);
        result.putBoolean("imeDismissed", true);
        result.putBoolean("draftRecovered", true);
    }

    private RecoverySample awaitClearedRecovery(Bundle result, boolean hiddenRequired) {
        long deadline = SystemClock.uptimeMillis() + WAIT_MS;
        String failure = "recovery-viewport-unavailable";
        do {
            RecoverySample first = sampleRecovery(result, !hiddenRequired);
            Viewport viewport = first.activity.viewport;
            if (viewport != null) {
                failure = "recovery-ime-still-visible";
                if (!hiddenRequired || !viewport.imeVisible) {
                    SystemClock.sleep(200);
                    DraftCheck cleared = checkDraft(Target.DRAFT_EMPTY, viewport, false);
                    failure = cleared.failure;
                    if (cleared.target != null) {
                        if (!hiddenRequired) result.putBoolean("draftClearedBeforeBack", true);
                        RecoverySample second = sampleRecovery(result, !hiddenRequired);
                        failure = "recovery-state-unstable";
                        if (first.agrees(second)) return second;
                    }
                }
            }
            SystemClock.sleep(200);
        } while (SystemClock.uptimeMillis() < deadline);
        throw new TrialFailure(failure);
    }

    private RecoverySample sampleRecovery(Bundle result, boolean beforeBack) {
        ActivityViewport state = inspectViewport(true);
        Integer gboardWindowId = state.viewport != null && state.viewport.imeVisible ? findGboardWindow() : null;
        String ime = state.viewport == null ? "unknown" : (state.viewport.imeVisible ? "visible" : "hidden");
        result.putString("recoveryLastActivity", state.state);
        result.putString("recoveryLastIme", ime);
        result.putBoolean("recoveryLastGboardWindow", gboardWindowId != null);
        if (beforeBack) {
            result.putString("recoveryBeforeActivity", state.state);
            result.putString("recoveryBeforeIme", ime);
            result.putBoolean("recoveryBeforeGboardWindow", gboardWindowId != null);
        }
        return new RecoverySample(state, gboardWindowId);
    }

    private Integer findGboardWindow() {
        Integer match = null;
        for (AccessibilityWindowInfo window : automation.getWindows()) {
            if (window.getType() != AccessibilityWindowInfo.TYPE_INPUT_METHOD
                    || window.getDisplayId() != Display.DEFAULT_DISPLAY) continue;
            AccessibilityNodeInfo root = window.getRoot();
            Rect bounds = new Rect();
            window.getBoundsInScreen(bounds);
            if (root == null || bounds.isEmpty() || !equal(GBOARD, root.getPackageName())) continue;
            if (match != null || window.getId() < 0) return null;
            match = window.getId();
        }
        return match;
    }

    private Viewport readViewport() {
        return inspectViewport(false).viewport;
    }

    private ActivityViewport inspectViewport(final boolean requireOwnedPage) {
        final ActivityViewport[] current = new ActivityViewport[1];
        runOnMainSync(new Runnable() {
            @Override
            public void run() {
                if (activity.isDestroyed()) {
                    current[0] = new ActivityViewport("destroyed", null);
                    return;
                }
                if (activity.isFinishing()) {
                    current[0] = new ActivityViewport("finishing", null);
                    return;
                }
                if (!activity.hasWindowFocus()) {
                    current[0] = new ActivityViewport("unfocused", null);
                    return;
                }
                if (requireOwnedPage && !isOwnedPage(activity.trialWebView())) {
                    current[0] = new ActivityViewport("page-unavailable", null);
                    return;
                }
                WindowInsets insets = activity.getWindow().getDecorView().getRootWindowInsets();
                if (insets == null) {
                    current[0] = new ActivityViewport("insets-unavailable", null);
                    return;
                }
                Insets occupied = insets.getInsets(
                        WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                Rect usable = new Rect(activity.getWindowManager().getCurrentWindowMetrics().getBounds());
                usable.inset(occupied.left, occupied.top, occupied.right, occupied.bottom);
                current[0] = usable.isEmpty() ? new ActivityViewport("geometry-unavailable", null)
                        : new ActivityViewport("focused", new Viewport(usable, insets.isVisible(WindowInsets.Type.ime())));
            }
        });
        return current[0];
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
                NativeTarget match = findUniqueTarget(target, viewport, null);
                if (match != null) return match;
            }
            SystemClock.sleep(200);
        } while (SystemClock.uptimeMillis() < deadline);
        throw new TrialFailure("unique-native-target-unavailable");
    }

    private NativeTarget awaitDraft(Target target, boolean imeVisible) {
        long deadline = SystemClock.uptimeMillis() + WAIT_MS;
        String failure = "dom-anchor-unavailable";
        do {
            Viewport viewport = readViewport();
            if (viewport != null && viewport.imeVisible == imeVisible) {
                DraftCheck draft = checkDraft(target, viewport, imeVisible);
                failure = draft.failure;
                if (draft.target != null) return draft.target;
            } else {
                failure = "dom-state-unverified";
            }
            SystemClock.sleep(200);
        } while (SystemClock.uptimeMillis() < deadline);
        throw new TrialFailure(failure);
    }

    private DraftCheck checkDraft(Target target, Viewport viewport, boolean requireDraftFocus) {
        DomDraft first = observeDraft(null, null);
        if (first == null) return new DraftCheck(null, "dom-anchor-unavailable");
        boolean valueMatches = target == Target.DRAFT_EMPTY ? first.value.equals("empty")
                : first.value.equals("upper-a") || first.value.equals("lower-a");
        if (!valueMatches || (requireDraftFocus && !first.focused) || (localeKnown && first.english != english)) {
            return new DraftCheck(null, "dom-state-unverified");
        }
        NativeTarget nativeDraft = findUniqueTarget(target, viewport, first);
        if (nativeDraft == null) return new DraftCheck(null, "native-bounds-unmatched");
        double x = (nativeDraft.bounds.exactCenterX() - first.viewBounds.left) / first.density;
        double y = (nativeDraft.bounds.exactCenterY() - first.viewBounds.top) / first.density;
        DomDraft second = observeDraft(x, y);
        Viewport refreshed = readViewport();
        if (first.agrees(second) && refreshed != null && refreshed.imeVisible == viewport.imeVisible
                && viewport.usable.equals(refreshed.usable)) {
            NativeTarget confirmed = findUniqueTarget(target, refreshed, second);
            if (confirmed != null && confirmed.bounds.equals(nativeDraft.bounds)) {
                english = second.english;
                localeKnown = true;
                return new DraftCheck(confirmed, "none");
            }
        }
        return new DraftCheck(null, "dom-native-recheck-failed");
    }

    private DomDraft observeDraft(final Double x, final Double y) {
        if (x != null && (y == null || !Double.isFinite(x) || !Double.isFinite(y) || x < 0 || y < 0)) return null;
        final CountDownLatch done = new CountDownLatch(1);
        final DomDraft[] snapshot = new DomDraft[1];
        runOnMainSync(new Runnable() {
            @Override
            public void run() {
                final WebView view = activity.trialWebView();
                if (!isOwnedPage(view)) {
                    done.countDown();
                    return;
                }
                // The optional point comes only from a previously corroborated native rectangle.
                String point = x == null ? "(null,null)" : "(" + x + "," + y + ")";
                view.evaluateJavascript(DRAFT_QUERY + point, new ValueCallback<String>() {
                    @Override
                    public void onReceiveValue(String value) {
                        try {
                            if (isOwnedPage(view)) snapshot[0] = decodeDraft(view, value);
                        } catch (JSONException | RuntimeException ignored) {
                            // Treat unreadable results as unavailable and never publish page data.
                        } finally {
                            done.countDown();
                        }
                    }
                });
            }
        });
        try {
            return done.await(DOM_WAIT_MS, TimeUnit.MILLISECONDS) ? snapshot[0] : null;
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw new TrialFailure("dom-observation-interrupted");
        }
    }

    private boolean isOwnedPage(WebView view) {
        return view != null && view == activity.trialWebView() && view.isAttachedToWindow() && view.isShown()
                && activity.hasWindowFocus() && ComposerActivity.ROUTE.equals(view.getUrl());
    }

    private static DomDraft decodeDraft(WebView view, String response) throws JSONException {
        if (response == null || response.length() > 1_024) return null;
        Object decoded = new JSONTokener(response).nextValue();
        if (!(decoded instanceof String)) return null;
        JSONObject sample = new JSONObject((String) decoded);
        double density = sample.getDouble("density");
        double width = sample.getDouble("width");
        double height = sample.getDouble("height");
        double left = sample.getDouble("left");
        double top = sample.getDouble("top");
        double right = sample.getDouble("right");
        double bottom = sample.getDouble("bottom");
        if (!(density > 0 && Double.isFinite(density) && width > 0 && height > 0 && left >= 0 && top >= 0
                && right > left && bottom > top && right <= width && bottom <= height
                && Math.abs(sample.getDouble("scale") - 1) <= 0.01
                && Math.abs(sample.getDouble("offsetLeft")) <= 0.01 && Math.abs(sample.getDouble("offsetTop")) <= 0.01
                && Math.abs(density - view.getResources().getDisplayMetrics().density) <= 0.02
                && Math.abs(width * density - view.getWidth()) <= EDGE_TOLERANCE
                && Math.abs(height * density - view.getHeight()) <= EDGE_TOLERANCE)) return null;
        Rect visible = new Rect();
        if (!view.getLocalVisibleRect(visible) || !visible.equals(new Rect(0, 0, view.getWidth(), view.getHeight()))
                || view.getPaddingLeft() != 0 || view.getPaddingTop() != 0
                || view.getPaddingRight() != 0 || view.getPaddingBottom() != 0
                || view.getScaleX() != 1 || view.getScaleY() != 1 || view.getRotation() != 0) return null;
        int[] screen = new int[2];
        view.getLocationOnScreen(screen);
        Rect viewBounds = new Rect(screen[0], screen[1], screen[0] + view.getWidth(), screen[1] + view.getHeight());
        Rect target = new Rect(screen[0] + (int) Math.floor(left * density), screen[1] + (int) Math.floor(top * density),
                screen[0] + (int) Math.ceil(right * density), screen[1] + (int) Math.ceil(bottom * density));
        if (target.isEmpty() || !viewBounds.contains(target)) return null;
        return new DomDraft(viewBounds, target, density,
                sample.getBoolean("english"), sample.getBoolean("focused"), sample.getString("value"));
    }

    private NativeTarget findUniqueTarget(Target target, Viewport viewport, DomDraft dom) {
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
                NativeTarget candidate = matchNode(target, node, windowBounds, dom);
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

    private NativeTarget matchNode(Target target, AccessibilityNodeInfo node, Rect windowBounds, DomDraft dom) {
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
                    && named(node, english ? "Send" : "送信") ? new NativeTarget(bounds, false, false, true) : null;
        }
        if (dom == null || !equal("android.widget.EditText", node.getClassName()) || !node.isEditable()
                || !dom.viewBounds.contains(bounds) || !agreeOnEdges(bounds, dom.targetBounds)) return null;
        CharSequence hint = node.getHintText();
        String expectedHint = dom.english ? HINT_EN : HINT_JA;
        String description = dom.english ? DESCRIPTION_EN : DESCRIPTION_JA;
        boolean hintMatched = equal(expectedHint, hint) || equal(expectedHint + " " + description, hint);
        CharSequence value = node.getText();
        boolean valueMatches = (dom.value.equals("empty") && (value == null || value.length() == 0))
                || (dom.value.equals("upper-a") && equal("A", value)) || (dom.value.equals("lower-a") && equal("a", value));
        return new NativeTarget(bounds, hintMatched, "message-draft".equals(node.getViewIdResourceName()), valueMatches);
    }

    private static boolean agreeOnEdges(Rect first, Rect second) {
        return Math.abs(first.left - second.left) <= EDGE_TOLERANCE
                && Math.abs(first.top - second.top) <= EDGE_TOLERANCE
                && Math.abs(first.right - second.right) <= EDGE_TOLERANCE
                && Math.abs(first.bottom - second.bottom) <= EDGE_TOLERANCE;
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
