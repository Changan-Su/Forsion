package com.forsion.tangu;

import android.app.Activity;
import android.app.Dialog;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.SystemClock;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Handler;
import android.os.Looper;
import android.security.NetworkSecurityPolicy;
import android.view.View;
import android.view.Window;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import android.webkit.CookieManager;
import android.webkit.SslErrorHandler;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URI;

import java.util.Collections;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Top-level device viewer, without the app's Capacitor bridge. Each navigation attempt owns its WebView. */
final class OwnUnitViewer {
    private static final int MAX_ROSTER_BYTES = 1024 * 1024;
    private final Activity activity;
    private final String id, name, lan, apiBase, account;
    private final CallerTokens tokens;
    private final Runnable onClose;
    private final SharedPreferences prefs;
    private final SharedPreferences.OnSharedPreferenceChangeListener authChanged = (p, key) -> {
        if ((key == null || NativeConfig.TOKEN_KEY.equals(key)) && !sameAccount()) dismiss();
    };
    private final Dialog dialog;
    private final LinearLayout content;
    private final TextView title;
    private final Button retry;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private WebView browser;
    private Runnable deadline;
    private OwnUnitPageRelay relay;
    private int generation;
    private boolean dismissed;

    OwnUnitViewer(Activity activity, String id, String name, String lan, CallerTokens tokens, Runnable onClose) {
        this.activity = activity;
        this.id = id;
        this.name = name;
        this.lan = lan;
        this.tokens = tokens;
        this.onClose = onClose;
        prefs = activity.getSharedPreferences(NativeConfig.PREFS_GROUP, Context.MODE_PRIVATE);
        this.apiBase = NativeConfig.apiBase(activity);
        this.account = NativeConfig.token(activity);
        dialog = new Dialog(activity);
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
        content = new LinearLayout(activity);
        content.setOrientation(LinearLayout.VERTICAL);
        LinearLayout toolbar = new LinearLayout(activity);
        Button close = new Button(activity);
        close.setText(R.string.unit_view_close);
        close.setOnClickListener(v -> dismiss());
        toolbar.addView(close);
        title = new TextView(activity);
        title.setMaxLines(2);
        toolbar.addView(title, new LinearLayout.LayoutParams(0, -2, 1));
        content.addView(toolbar);
        retry = new Button(activity);
        retry.setText(R.string.unit_view_retry);
        retry.setOnClickListener(v -> authorize(false));
        content.addView(retry);
        retry.setVisibility(View.GONE);
        dialog.setContentView(content);
        dialog.setOnDismissListener(d -> dispose());
    }

    void show() {
        prefs.registerOnSharedPreferenceChangeListener(authChanged);
        dialog.show();
        Window window = dialog.getWindow();
        if (window != null) window.setLayout(-1, -1);
        authorize(lan != null);
    }

    private boolean sameAccount() { return account != null && account.equals(NativeConfig.token(activity)); }

    static URI lanOrigin(String input) {
        if (input == null) return null;
        try {
            URI u = new URI(input);
            if (!("http".equals(u.getScheme()) || "https".equals(u.getScheme())) || u.getRawUserInfo() != null ||
                    u.getRawQuery() != null || u.getRawFragment() != null || !("".equals(u.getPath()) || "/".equals(u.getPath()))) return null;
            String host = u.getHost();
            if (host == null || !host.matches("[0-9]+(\\.[0-9]+){3}")) return null;
            String[] parts = host.split("\\.");
            for (String part : parts) if (!part.matches("0|[1-9][0-9]{0,2}") || Integer.parseInt(part) > 255) return null;
            int first = Integer.parseInt(parts[0]), second = Integer.parseInt(parts[1]);
            if (!(first == 10 || (first == 192 && second == 168) || (first == 172 && second >= 16 && second <= 31))) return null;
            return new URI(u.getScheme(), null, host, u.getPort(), null, null, null);
        } catch (Exception ignored) { return null; }
    }

    private static boolean matchesDevice(URI origin, String id) {
        HttpURLConnection c = null;
        boolean cookies = NoCookieJar.enter();
        try {
            long deadline = SystemClock.elapsedRealtime() + 2200;
            c = (HttpURLConnection) origin.resolve("/unit/meta").toURL().openConnection();
            c.setConnectTimeout(1500); c.setReadTimeout(1500);
            c.setInstanceFollowRedirects(false); c.setUseCaches(false);
            if (c.getResponseCode() != 200) return false;
            try (InputStream in = c.getInputStream(); ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
                byte[] buf = new byte[1024];
                for (int n; (n = in.read(buf)) != -1; ) {
                    if (SystemClock.elapsedRealtime() > deadline || bytes.size() + n > 32768) return false;
                    bytes.write(buf, 0, n);
                }
                return id.equals(new JSONObject(bytes.toString("UTF-8")).optString("unitId"));
            }
        } catch (Exception ignored) { return false; }
        finally { if (c != null) c.disconnect(); NoCookieJar.exit(cookies); }
    }

    private void authorize(boolean tryDirect) {
        int attempt = ++generation;
        clearBrowser();
        retry.setVisibility(View.GONE);
        title.setText(activity.getString(tryDirect ? R.string.unit_view_lan : R.string.unit_view_relay, name));
        if (!sameAccount()) { failed(R.string.unit_view_auth); return; }
        worker.execute(() -> {
            int reason = R.string.unit_view_failed;
            try {
                if (apiBase == null) throw new IllegalStateException();
                UnitHttp.Resp roster = new UnitHttp.UrlConnection(MAX_ROSTER_BYTES).send("GET", apiBase + "/units",
                        Collections.singletonMap("Authorization", "Bearer " + account), null);
                if (roster.status == 401) reason = R.string.unit_view_auth;
                if (roster.status != 200) throw new IllegalStateException();
                JSONArray units = new JSONObject(roster.body).getJSONArray("units");
                JSONObject owned = null;
                for (int i = 0; i < units.length(); i++) {
                    JSONObject row = units.getJSONObject(i);
                    if (id.equals(row.optString("id"))) { owned = row; break; }
                }
                if (owned == null) { reason = R.string.unit_view_missing; throw new IllegalStateException(); }
                if (!sameAccount()) { reason = R.string.unit_view_auth; throw new IllegalStateException(); }
                URI direct = tryDirect ? lanOrigin(owned.optString("lanUrl")) : null;
                boolean usable = direct != null && ("https".equals(direct.getScheme()) ||
                        NetworkSecurityPolicy.getInstance().isCleartextTrafficPermitted(direct.getHost()));
                boolean matched = usable && matchesDevice(direct, id);
                main.post(() -> {
                    if (!live(attempt)) return;
                    if (matched) navigate(attempt, direct.toString() + "/", true);
                    else openRelay();
                });
            } catch (Exception ignored) {
                int message = reason;
                main.post(() -> { if (live(attempt)) failed(message); });
            }
        });
    }

    private void openRelay() {
        int attempt = ++generation;
        clearBrowser();
        title.setText(activity.getString(R.string.unit_view_relay, name));
        if (!sameAccount()) { failed(R.string.unit_view_auth); return; }
        worker.execute(() -> {
            OwnUnitPageRelay next = null;
            try {
                next = new OwnUnitPageRelay(apiBase, id, new OwnUnitPageRelay.Credentials() {
                    public String account() { return sameAccount() ? account : null; }
                    public String caller(boolean force) throws UnitError { return tokens.get(force); }
                });
                next.start(10000, true);
                OwnUnitPageRelay started = next;
                main.post(() -> {
                    if (!live(attempt)) { stop(started); return; }
                    relay = started;
                    navigate(attempt, started.pageUrl(), false);
                });
            } catch (Exception ignored) {
                if (next != null) next.stop();
                int message = sameAccount() ? R.string.unit_view_failed : R.string.unit_view_auth;
                main.post(() -> { if (live(attempt)) failed(message); });
            }
        });
    }

    private boolean live(int attempt) { return !dismissed && attempt == generation; }

    private void navigate(int attempt, String url, boolean direct) {
        String pageUrl = url + "?ui=mobile";
        Uri root = Uri.parse(url);
        WebView view = new WebView(activity);
        browser = view;
        boolean separateProfile = WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE);
        if (separateProfile) WebViewCompat.setProfile(view, "own-unit-" + id);
        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(separateProfile);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        CookieManager.getInstance().setAcceptThirdPartyCookies(view, false);
        Runnable timeout = () -> { if (live(attempt)) { if (direct) openRelay(); else failed(R.string.unit_view_failed); } };
        deadline = timeout;
        main.postDelayed(timeout, direct ? 5000 : 30000);
        view.setWebViewClient(new WebViewClient() {
            private boolean allowed(Uri uri) {
                return root.getScheme().equals(uri.getScheme()) && root.getEncodedAuthority().equals(uri.getEncodedAuthority())
                        && (direct || (uri.getEncodedPath() != null && uri.getEncodedPath().startsWith(root.getEncodedPath())));
            }
            private void error(int status) {
                if (!live(attempt)) return;
                if (direct) openRelay();
                else failed(status == 401 ? R.string.unit_view_auth : R.string.unit_view_failed);
            }
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) { return !allowed(req.getUrl()); }
            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest req) {
                if (allowed(req.getUrl())) return null;
                return new WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
            }
            @Override public void onReceivedSslError(WebView v, SslErrorHandler handler, SslError ssl) {
                handler.cancel();
                if (pageUrl.equals(ssl.getUrl())) error(0);
            }
            @Override public void onReceivedError(WebView v, WebResourceRequest req, WebResourceError e) {
                if (req.isForMainFrame()) error(0);
            }
            @Override public void onReceivedHttpError(WebView v, WebResourceRequest req, WebResourceResponse res) {
                if (req.isForMainFrame()) error(res.getStatusCode());
            }
            @Override public void onPageFinished(WebView v, String finished) {
                if (!live(attempt) || !allowed(Uri.parse(finished))) return;
                main.removeCallbacks(timeout);
                title.setText(direct ? root.getEncodedAuthority() : name);
            }
        });
        content.addView(view, new LinearLayout.LayoutParams(-1, 0, 1));
        view.loadUrl(pageUrl);
    }

    private void failed(int message) {
        ++generation;
        clearBrowser();
        title.setText(message);
        retry.setVisibility(View.VISIBLE);
    }
    private static void stop(OwnUnitPageRelay relay) { new Thread(relay::stop, "unit-page-close").start(); }
    private void clearBrowser() {
        if (deadline != null) { main.removeCallbacks(deadline); deadline = null; }
        if (browser != null) {
            content.removeView(browser); browser.stopLoading(); browser.setWebViewClient(new WebViewClient()); browser.destroy(); browser = null;
        }
        if (relay != null) { stop(relay); relay = null; }
    }
    boolean isShowing() { return dialog.isShowing(); }
    void dismiss() { dialog.dismiss(); }
    private void dispose() {
        dismissed = true;
        prefs.unregisterOnSharedPreferenceChangeListener(authChanged);
        onClose.run();
        clearBrowser();
        worker.shutdownNow();
    }
}
