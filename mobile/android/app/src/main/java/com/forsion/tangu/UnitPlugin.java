package com.forsion.tangu;

import android.content.Context;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;
import android.util.Log;
import android.webkit.WebView;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.WebViewListener;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.util.Base64;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * 手机作为 Unit 的原生半身(P1-K8,规格 K8 §3.3):身份(登记 / 换票 / 自愈)+ 远端引擎请求的 HTTP 中继。
 * JS 侧:mobile/src/unitNative.ts(registerPlugin('ForsionUnit'))→ mobileShim(window.fetch 前置 + window.tangu.unit*)。
 *
 * | 方法               | 返回                                                  |
 * |--------------------|-------------------------------------------------------|
 * | config()           | {apiBase}(构建期烤死的地址,非机密;只读)                    |
 * | attach()           | {apiBase} + 取消全部在途中继(新页面的握手;启动断言用这个)     |
 * | status()           | {registered, unitId?, name?}(只读本地,无网络、不排在登记后面) |
 * | ensureRegistered() | {unitId, name, created};reject code 见 UnitError       |
 * | forget({remote})   | {ok}                                                  |
 * | request(opts, cb)  | RETURN_CALLBACK + keepAlive:多次回调 head / chunk / end / error |
 * | cancel({id})       | {ok}                                                  |
 *
 * ⚠️ 设备密钥、调用方凭据、调用方票**永不**出现在任何 resolve / reject / 日志里(S1)。
 *
 * 页面生命周期(评审 P1):WebView 重载 / 跳走时(深链重登、切界面模式、ErrorBoundary 都会 reload)旧页面的 keepAlive
 * 回调已经没人接了,在途的中继(尤其长连 SSE)必须收掉,否则一直读、一直占着 16 个名额,几次重载后手机再也连不上任何电脑。
 * 三道:① onPageStarted(Bridge.reset 同一时刻)→ relay.cancelAll();② 新页面握手 attach() 再取消一遍(兜住「旧页面
 * 在重载前发出、却在 onPageStarted 之后才轮到执行」的那条 request);③ 每条回调按页面代数判活,代数变了就取消自己、不再发。
 */
@CapacitorPlugin(name = "ForsionUnit")
public class UnitPlugin extends Plugin {
    private static final String TAG = "ForsionUnit";

    private UnitRegistrar registrar;
    private CallerTokens tokens;
    private UnitRelay relay;
    private OwnUnitViewer pageViewer;
    /** 页面代数:每次 onPageStarted +1。CallSink 记下出生时的代数,不等就说明它属于已经不在的页面。 */
    private final AtomicInteger pageGen = new AtomicInteger();
    private final ExecutorService identityPool = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "forsion-unit-identity");
        t.setDaemon(true);
        return t;
    });

    @Override
    public void load() {
        final Context ctx = getContext().getApplicationContext();
        UnitRegistrar.Log log = (msg) -> Log.i(TAG, msg);
        UnitRegistrar.Clock clock = new UnitRegistrar.Clock() {
            @Override
            public long elapsedMs() {
                return SystemClock.elapsedRealtime();
            }

            @Override
            public long wallMs() {
                return System.currentTimeMillis();
            }
        };
        UnitRegistrar.Env env = new UnitRegistrar.Env() {
            @Override
            public String apiBase() {
                return NativeConfig.apiBase(ctx);
            }

            @Override
            public String forsionToken() {
                return NativeConfig.token(ctx);
            }

            @Override
            public String deviceName() {
                String n = null;
                try {
                    n = Settings.Global.getString(ctx.getContentResolver(), Settings.Global.DEVICE_NAME);
                } catch (Exception ignored) {
                    // 部分 ROM 不给读
                }
                if (n == null || n.trim().isEmpty()) n = Build.MANUFACTURER + " " + Build.MODEL;
                return n;
            }
        };
        UnitHttp http = new UnitHttp.UrlConnection();
        registrar = new UnitRegistrar(env, http, new PrefsUnitStore(ctx), clock, log);
        tokens = new CallerTokens(registrar, http, clock, log);
        relay = new UnitRelay(NativeConfig.apiBase(ctx), () -> NativeConfig.token(ctx), new UnitRelay.Tokens() {
            @Override
            public String get(boolean force, boolean existingCallerOnly) throws UnitError {
                return tokens.get(force, existingCallerOnly);
            }

            @Override
            public void invalidate() {
                tokens.invalidate();
            }
        }, log, localEngineRoute(ctx));
        // onPageStarted 在 UI 线程,cancelAll 只翻标记、断开交给后台线程。
        // ⚠️ 不能在 load() 里直接 addWebViewListener:Capacitor 7.6 的 Bridge.Builder.create() 先 new Bridge(…)(插件 load() 在构造里跑),
        //    之后才 setWebViewListeners(builder 的表)整张替换 —— load() 里加的监听静默失效,①③ 两道防线从没生效过(DownloadsPlugin 模拟器实测)。
        //    挪到主线程下一拍,那时 create() 已返回、表不会再被换。
        new Handler(Looper.getMainLooper()).post(() -> getBridge().addWebViewListener(new WebViewListener() {
            @Override
            public void onPageStarted(WebView webView) {
                if (pageViewer != null) pageViewer.dismiss();
                pageGen.incrementAndGet();
                int n = relay.cancelAll();
                if (n > 0) Log.i(TAG, "[relay] page (re)load: cancelled " + n + " in-flight relayed request(s)");
            }
        }));
    }

    /** 「这台手机」:包里带了启动器才接上(没带 → 保留 id 的请求 bad_path)。 */
    private static UnitRelay.Local localEngineRoute(Context ctx) {
        final com.forsion.tangu.localengine.LocalEngine engine = com.forsion.tangu.localengine.LocalEngine.get(ctx);
        if (!engine.available()) return null;
        return new UnitRelay.Local() {
            @Override
            public UnitRelay.Endpoint acquire(boolean write) {
                int[] port = new int[1];
                String token = engine.acquireEndpoint(write, port);
                return token == null ? null : new UnitRelay.Endpoint(port[0], token);
            }

            @Override
            public void ended() {
                engine.requestEnded();
            }
        };
    }

    @PluginMethod
    public void openOwnPage(PluginCall call) {
        String id = call.getString("unitId");
        if (!RelayPaths.isUnitId(id)) { call.reject("Invalid device"); return; }
        getActivity().runOnUiThread(() -> {
            if (pageViewer != null) pageViewer.dismiss();
            pageViewer = new OwnUnitViewer(getActivity(), id, call.getString("name", ""), call.getString("lanUrl"), tokens,
                    () -> { if (pageViewer != null && !pageViewer.isShowing()) pageViewer = null; });
            pageViewer.show();
            call.resolve();
        });
    }

    @Override protected void handleOnDestroy() {
        if (pageViewer != null) pageViewer.dismiss();
        super.handleOnDestroy();
    }

    @PluginMethod
    public void config(PluginCall call) {
        JSObject o = new JSObject();
        String base = NativeConfig.apiBase(getContext());
        o.put("apiBase", base == null ? JSONObject.NULL : base);
        call.resolve(o);
    }

    /**
     * 新页面的握手(unitBridge.ts 启动时调一次,首个中继请求等它):回 apiBase 供启动断言,并取消此刻全部在途中继 ——
     * 本页面的请求都要等这个握手返回才发得出去,所以此刻在途的一定属于之前的页面。
     */
    @PluginMethod
    public void attach(PluginCall call) {
        int n = relay.cancelAll();
        if (n > 0) Log.i(TAG, "[relay] attach: cancelled " + n + " orphaned relayed request(s)");
        config(call);
    }

    /** 只读本地;registrar.current() 不拿登记用的监视器(评审 P2:这里跑在所有插件共用的线程上)。 */
    @PluginMethod
    public void status(PluginCall call) {
        UnitIdentity id = registrar.current();
        JSObject o = new JSObject();
        o.put("registered", id != null);
        o.put("unitId", id == null ? JSONObject.NULL : id.unitId);
        o.put("name", id == null ? JSONObject.NULL : id.name);
        call.resolve(o);
    }

    @PluginMethod
    public void ensureRegistered(PluginCall call) {
        identityPool.execute(() -> {
            try {
                UnitRegistrar.Ensured e = registrar.ensure();
                JSObject o = new JSObject();
                o.put("unitId", e.identity.unitId);
                o.put("name", e.identity.name);
                o.put("created", e.created);
                call.resolve(o);
            } catch (UnitError err) {
                call.reject(err.getMessage(), err.code);
            } catch (RuntimeException err) {
                call.reject(err.getClass().getSimpleName(), "network");
            }
        });
    }

    @PluginMethod
    public void forget(PluginCall call) {
        final boolean remote = Boolean.TRUE.equals(call.getBoolean("remote", false));
        identityPool.execute(() -> {
            registrar.forget(remote);
            tokens.invalidate();
            JSObject o = new JSObject();
            o.put("ok", true);
            call.resolve(o);
        });
    }

    @PluginMethod(returnType = PluginMethod.RETURN_CALLBACK)
    public void request(final PluginCall call) {
        call.setKeepAlive(true);
        Map<String, String> headers = new HashMap<>();
        JSObject h = call.getObject("headers", new JSObject());
        if (h != null) {
            for (Iterator<String> it = h.keys(); it.hasNext(); ) {
                String k = it.next();
                headers.put(k, h.optString(k, ""));
            }
        }
        String body = call.getData().has("body") && !call.getData().isNull("body") ? call.getString("body") : null;
        boolean existingCallerOnly = Boolean.TRUE.equals(call.getBoolean("existingCallerOnly", false));
        UnitRelay.Req req = new UnitRelay.Req(call.getString("id"), call.getString("unitId"), call.getString("path"), call.getString("method"), headers, body, existingCallerOnly);
        relay.start(req, new CallSink(call, req.id, pageGen.get()));
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        String id = call.getString("id");
        if (id != null) relay.cancel(id);
        JSObject o = new JSObject();
        o.put("ok", true);
        call.resolve(o);
    }

    /**
     * 把中继事件接到 keepAlive 回调上。最后一条消息前 setKeepAlive(false)(JS 端据 save:false 丢掉回调),
     * 之后经 bridge.execute 释放 —— 排在 Bridge 自己那次 saveCall 之后,不会漏删。
     */
    private final class CallSink implements UnitRelay.Sink {
        private final PluginCall call;
        private final String id;
        private final int gen;
        private final AtomicBoolean done = new AtomicBoolean(false);

        CallSink(PluginCall call, String id, int gen) {
            this.call = call;
            this.id = id;
            this.gen = gen;
        }

        private void send(JSObject o, boolean last) {
            if (gen != pageGen.get()) {
                // 出生的页面已经不在了:别往新页面投递旧回调,顺手把自己取消(cancelAll 漏掉的那条也收得住)
                if (id != null && !done.get()) relay.cancel(id);
                done.set(true);
                return;
            }
            if (last) {
                if (!done.compareAndSet(false, true)) return;
                call.setKeepAlive(false);
            } else if (done.get()) {
                return;
            }
            call.resolve(o);
        }

        @Override
        public void head(int status, Map<String, String> headers) {
            JSObject o = new JSObject();
            o.put("type", "head");
            o.put("status", status);
            JSObject hs = new JSObject();
            for (Map.Entry<String, String> e : headers.entrySet()) hs.put(e.getKey(), e.getValue());
            o.put("headers", hs);
            send(o, false);
        }

        @Override
        public void chunk(byte[] buf, int off, int len) {
            byte[] slice = new byte[len];
            System.arraycopy(buf, off, slice, 0, len);
            JSObject o = new JSObject();
            o.put("type", "chunk");
            o.put("b64", Base64.getEncoder().encodeToString(slice));
            send(o, false);
        }

        @Override
        public void end() {
            JSObject o = new JSObject();
            o.put("type", "end");
            send(o, true);
        }

        @Override
        public void error(String code, String message) {
            JSObject o = new JSObject();
            o.put("type", "error");
            o.put("code", code);
            if (message != null) o.put("message", message);
            send(o, true);
        }

        @Override
        public void close() {
            if (!done.get()) error("network", "cancelled"); // 被取消:JS 早已收尾,这条只为让它丢掉回调
            getBridge().execute(() -> getBridge().releaseCall(call));
        }
    }
}
