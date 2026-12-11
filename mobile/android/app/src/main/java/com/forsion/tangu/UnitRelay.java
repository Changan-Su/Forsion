package com.forsion.tangu;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.ProtocolException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Semaphore;

/**
 * 原生 HTTP 中继(P1-K8,规格 K8 §3.3;裁决 INTEGRATION R-04 / R-06)。不依赖 android.*,JVM 单测(UnitRelayTest,真 HTTP)。
 *
 * 执行规则:
 *  1. 目的地只由原生拼:`apiBase + "/units/" + unitId + "/proxy" + path`;RelayPaths.check 不过 → bad_path,一个请求都不发。
 *  2. 头从零重建:Authorization = forsion_token(原生现读,JS 递来的丢弃)、X-Forsion-Caller = 调用方票、
 *     外加 JS 的 content-type / accept 两个;其余一律丢(C1:来源 / 身份头不许自报)。进程全局的 cookie 罐也不碰
 *     (NoCookieJar:Capacitor 把 WebView 的罐装成了全局 CookieHandler,不挡就会带上 / 存下 apiBase 主机的 cookie)。
 *  3. 发请求前先换到票;换不到就**不发匿名请求**(失败关闭,S4),按原因交给 JS(UnitError.relayCode):
 *     断网 / 5xx / 429 → network(JS 抛 TypeError,渲染层当离线暂停重试);401 → auth_expired(JS 合成 401,走复检账号);
 *     server 不支持 → caller_unsupported;明确拒绝 → caller_unavailable(JS 合成 503,终局)。
 *  4. body 只收字符串,UTF-8 ≤ 10MB(hub 隧道上限)→ 否则 too_large。
 *  5. 403 且 code ∈ {UNIT_CALLER_INVALID, UNIT_CALLER_EXPIRED}、且还没向 JS 交过 head → 强制换票重发**一次**;再失败原样交给 JS(R-04)。
 *  6. 连接 15s;accept 含 text/event-stream 时读超时 0(取消由 JS 驱动),否则 120s。不跟随重定向。
 *  7. 并发 ≤ 16(超出 → relay_busy);响应累计 > 256MB → too_large 并断开。每次 read 到的字节立即交出去(SSE 不攒包)。
 *  8. 日志只记 id、方法、状态码、时长;不记 path / query / body / 任何头。
 * 10. 「这台手机」(本机引擎,localengine/):unitId = {@link #PHONE_ENGINE_ID}(保留 id,hub 不会发)时目的地改成
 *     `http://127.0.0.1:<本机引擎端口>` + path 去掉 `/engine` 前缀;Authorization = 本机令牌(原生现取,页面拿不到);
 *     不换票、不带 forsion_token、不碰 apiBase。只放 `/engine…`。引擎没在跑:写请求(非 GET/HEAD)会先把它拉起来,
 *     GET 只在用户刚选过 / 刚发过消息时拉起(被动轮询不拉起、也不续闲置计时),否则立即 network。
 *  9. 页面重载 / 跳走 → {@link #cancelAll()}(UnitPlugin 挂在 onPageStarted 与新页面的握手上):在途请求全属于已经不在的页面,
 *     不取消的话长连 SSE 会一直读、一直占着 16 个名额,几次重载之后所有中继请求都 relay_busy(评审 P1)。
 */
final class UnitRelay {
    /** 逐条交给 JS 的出口(UnitPlugin 把它接到 keepAlive 回调上)。close() 恰好调一次,在一切结束之后(含被取消)。 */
    interface Sink {
        void head(int status, Map<String, String> headers);

        void chunk(byte[] buf, int off, int len);

        void end();

        void error(String code, String message);

        void close();
    }

    interface Tokens {
        String get(boolean force, boolean existingCallerOnly) throws UnitError;

        void invalidate();
    }

    interface Auth {
        /** forsion_token,每次现读;null = 已登出。 */
        String forsionToken();
    }

    /** 「这台手机」的保留 id(小写 uuid 形状,过 RelayPaths 的形状闸;hub 发的 id 是随机 v4,撞不上)。与 JS 侧 phoneEngine.ts 同值。 */
    static final String PHONE_ENGINE_ID = "00000000-0000-4000-8000-000000000001";

    /** 本机引擎的入口(UnitPlugin 接到 LocalEngine;JVM 单测给假的)。 */
    interface Local {
        /**
         * 在跑的引擎,并且同一步登记一个在途请求(空闲自停据此判,两步分开会有窗口);write = 非 GET/HEAD(只有它能拉起、续闲置计时)。
         * null = 不可用 → network,不登记。阻塞(可能等引擎起来)。返回非 null 时调用方必须恰好调一次 ended()。
         */
        Endpoint acquire(boolean write);

        void ended();
    }

    static final class Endpoint {
        final int port;
        final String token;

        Endpoint(int port, String token) {
            this.port = port;
            this.token = token;
        }
    }

    static final class Req {
        final String id;
        final String unitId;
        final String path;
        final String method;
        final Map<String, String> headers;
        final String body;
        final boolean existingCallerOnly;

        Req(String id, String unitId, String path, String method, Map<String, String> headers, String body) {
            this(id, unitId, path, method, headers, body, false);
        }

        Req(String id, String unitId, String path, String method, Map<String, String> headers, String body, boolean existingCallerOnly) {
            this.id = id;
            this.unitId = unitId;
            this.path = path;
            this.method = method == null ? "GET" : method.toUpperCase(Locale.ROOT);
            this.headers = headers == null ? Collections.emptyMap() : headers;
            this.body = body;
            this.existingCallerOnly = existingCallerOnly;
        }
    }

    static final int MAX_CONCURRENT = 16;
    static final int MAX_BODY_BYTES = 10 * 1024 * 1024;
    static final long MAX_RESPONSE_BYTES = 256L * 1024 * 1024;
    static final int CONNECT_MS = 15_000;
    static final int READ_MS = 120_000;
    static final int ERROR_PEEK = 64 * 1024;
    private static final int BUF = 16 * 1024;
    private static final Set<String> METHODS = new HashSet<>(java.util.Arrays.asList("GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"));
    private static final String[] PASS_REQUEST = {"content-type", "accept"};
    private static final String[] PASS_RESPONSE = {"content-type", "content-disposition", "cache-control"};

    private static final class Active {
        volatile boolean cancelled;
        volatile HttpURLConnection conn;
    }

    private final String apiBase;
    private final Auth auth;
    private final Tokens tokens;
    private final UnitRegistrar.Log log;
    private final Semaphore slots = new Semaphore(MAX_CONCURRENT);
    private final ExecutorService pool = Executors.newCachedThreadPool(r -> {
        Thread t = new Thread(r, "forsion-unit-relay");
        t.setDaemon(true);
        return t;
    });
    private final Map<String, Active> active = new ConcurrentHashMap<>();
    private final Local local;

    /** apiBase 为 null(forsion-native.json 缺席 / 不合规)时每个请求都回 caller_unsupported。 */
    UnitRelay(String apiBase, Auth auth, Tokens tokens, UnitRegistrar.Log log) {
        this(apiBase, auth, tokens, log, null);
    }

    /** local 为 null(包里没带本机引擎)时,保留 id 的请求一律 bad_path。 */
    UnitRelay(String apiBase, Auth auth, Tokens tokens, UnitRegistrar.Log log, Local local) {
        this.apiBase = apiBase;
        this.auth = auth;
        this.tokens = tokens;
        this.log = log;
        this.local = local;
    }

    /** 起一个请求(立即返回;结果全走 sink)。 */
    void start(Req r, Sink sink) {
        if (r.id == null || r.id.isEmpty() || active.containsKey(r.id)) {
            sink.error("bad_path", "bad request id");
            sink.close();
            return;
        }
        if (!slots.tryAcquire()) {
            sink.error("relay_busy", "too many relayed requests");
            sink.close();
            return;
        }
        Active a = new Active();
        active.put(r.id, a);
        try {
            pool.execute(() -> {
                try {
                    run(r, sink, a);
                } finally {
                    active.remove(r.id);
                    slots.release();
                    sink.close();
                }
            });
        } catch (RuntimeException e) {
            active.remove(r.id);
            slots.release();
            sink.error("relay_busy", "relay pool rejected the request");
            sink.close();
        }
    }

    /** JS 中止 / reader.cancel():断开连接,之后这个请求不再往 sink 送任何东西(close 照调)。 */
    void cancel(String id) {
        Active a = active.get(id);
        if (a == null) return;
        a.cancelled = true;
        disconnect(a);
    }

    /**
     * 取消全部在途请求(页面重载 / 跳走:它们的 JS 回调已经没人接了)。返回取消的条数。
     * 只在调用线程上翻标记;断开交给后台线程 —— onPageStarted 在 UI 线程,关 HTTPS 连接要写 close_notify,会触 StrictMode。
     * 还卡在换票里的请求(没有连接可断)出来后看到标记就不再发(run 里连之前 / 连之后各查一次)。
     */
    int cancelAll() {
        final List<Active> all = new ArrayList<>(active.values());
        for (Active a : all) a.cancelled = true;
        if (all.isEmpty()) return 0;
        Runnable drop = () -> {
            for (Active a : all) disconnect(a);
        };
        try {
            pool.execute(drop);
        } catch (RuntimeException e) {
            drop.run();
        }
        return all.size();
    }

    private static void disconnect(Active a) {
        HttpURLConnection c = a.conn;
        if (c == null) return;
        try {
            c.disconnect();
        } catch (RuntimeException ignored) {
            // 断开时的竞态异常无所谓
        }
    }

    int inFlight() {
        return active.size();
    }

    private void run(Req r, Sink sink, Active a) {
        boolean prevNoCookies = NoCookieJar.enter();
        try {
            runNoCookies(r, sink, a);
        } finally {
            NoCookieJar.exit(prevNoCookies);
        }
    }

    private void runNoCookies(Req r, Sink sink, Active a) {
        long t0 = System.nanoTime();
        int status = -1;
        try {
            if (!RelayPaths.check(r.unitId, r.path) || !METHODS.contains(r.method)) {
                sink.error("bad_path", "outside the relay grammar");
                return;
            }
            byte[] body = r.body == null ? null : r.body.getBytes(StandardCharsets.UTF_8);
            if (body != null && (r.method.equals("GET") || r.method.equals("HEAD"))) {
                sink.error("bad_path", "GET/HEAD cannot carry a body");
                return;
            }
            if (body != null && body.length > MAX_BODY_BYTES) {
                sink.error("too_large", "request body over 10MB");
                return;
            }
            if (PHONE_ENGINE_ID.equals(r.unitId)) {
                status = runLocal(r, body, sink, a);
                return;
            }
            if (apiBase == null) {
                sink.error("caller_unsupported", "no usable apiBase in this build");
                return;
            }
            String url = apiBase + "/units/" + r.unitId + "/proxy" + r.path;
            String accept = header(r.headers, "accept");
            boolean stream = accept != null && accept.toLowerCase(Locale.ROOT).contains("text/event-stream");
            for (int attempt = 0; attempt < 2; attempt++) {
                if (a.cancelled) return;
                String ticket;
                try {
                    ticket = tokens.get(attempt > 0, r.existingCallerOnly);
                } catch (UnitError e) {
                    if (a.cancelled) return;
                    sink.error(e.relayCode(), e.getMessage());
                    return;
                }
                String bearer = auth.forsionToken();
                if (bearer == null) {
                    sink.error(UnitError.CALLER_UNAVAILABLE, "not signed in");
                    return;
                }
                HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
                a.conn = c;
                if (a.cancelled) {
                    c.disconnect();
                    return;
                }
                try {
                    c.setConnectTimeout(CONNECT_MS);
                    c.setReadTimeout(stream ? 0 : READ_MS);
                    c.setInstanceFollowRedirects(false);
                    c.setUseCaches(false);
                    try {
                        c.setRequestMethod(r.method);
                    } catch (ProtocolException e) {
                        sink.error("bad_path", "method not supported by this platform");
                        return;
                    }
                    c.setRequestProperty("Authorization", "Bearer " + bearer);
                    c.setRequestProperty("X-Forsion-Caller", ticket);
                    for (String k : PASS_REQUEST) {
                        String v = header(r.headers, k);
                        if (v != null && !v.isEmpty() && v.indexOf('\n') < 0 && v.indexOf('\r') < 0) c.setRequestProperty(k, v);
                    }
                    if (body != null) {
                        c.setDoOutput(true);
                        c.setFixedLengthStreamingMode(body.length);
                        try (OutputStream os = c.getOutputStream()) {
                            os.write(body);
                        }
                    }
                    status = c.getResponseCode();
                    if (a.cancelled) return;
                    if (status == 403 && attempt == 0) {
                        byte[] peek = readUpTo(c.getErrorStream(), ERROR_PEEK);
                        String code = codeOf(peek);
                        if ("UNIT_CALLER_INVALID".equals(code) || "UNIT_CALLER_EXPIRED".equals(code)) {
                            tokens.invalidate();
                            continue; // 还没交过 head:换票重发一次
                        }
                        sink.head(status, responseHeaders(c));
                        if (peek.length > 0) sink.chunk(peek, 0, peek.length);
                        sink.end();
                        return;
                    }
                    sink.head(status, responseHeaders(c));
                    if (r.method.equals("HEAD") || status == 204 || status == 205 || status == 304) {
                        sink.end();
                        return;
                    }
                    InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream();
                    if (in == null) {
                        sink.end();
                        return;
                    }
                    long total = 0;
                    byte[] buf = new byte[BUF];
                    try (InputStream s = in) {
                        for (int n; (n = s.read(buf)) >= 0; ) {
                            if (a.cancelled) return;
                            if (n == 0) continue;
                            total += n;
                            if (total > MAX_RESPONSE_BYTES) {
                                sink.error("too_large", "response over 256MB");
                                return;
                            }
                            sink.chunk(buf, 0, n);
                        }
                    }
                    if (!a.cancelled) sink.end();
                    return;
                } finally {
                    c.disconnect();
                }
            }
            // 两次都拿到坏票 403:第二次那个 403 在循环里原样交出去了,走不到这里。
        } catch (IOException e) {
            if (!a.cancelled) sink.error("network", e.getClass().getSimpleName());
        } catch (RuntimeException e) {
            if (!a.cancelled) sink.error("network", e.getClass().getSimpleName());
        } finally {
            long ms = (System.nanoTime() - t0) / 1_000_000;
            log.w("[relay] " + r.id + " " + r.method + " → " + (a.cancelled ? "cancelled" : String.valueOf(status)) + " in " + ms + "ms");
        }
    }

    /** 「这台手机」:见类注释第 10 条。返回状态码(日志用)。 */
    private int runLocal(Req r, byte[] body, Sink sink, Active a) throws IOException {
        int q = r.path.indexOf('?');
        String pathPart = q < 0 ? r.path : r.path.substring(0, q);
        if (local == null || !(pathPart.equals("/engine") || pathPart.startsWith("/engine/"))) {
            sink.error("bad_path", "outside the local engine grammar");
            return -1;
        }
        String rest = r.path.substring("/engine".length());
        if (rest.isEmpty() || rest.startsWith("?")) rest = "/" + rest;
        if (r.method.equals("PUT") && pathPart.matches("(?i)/engine/agent/phone/human-sync/?")) {
            sink.error("bad_path", "use the native phone settings bridge");
            return -1;
        }
        boolean write = !(r.method.equals("GET") || r.method.equals("HEAD"));
        Endpoint ep = local.acquire(write);
        if (ep == null) {
            if (!a.cancelled) sink.error("network", "local engine not running");
            return -1;
        }
        HttpURLConnection c = null;
        try { // acquire 已登记在途;与 finally 里的 ended() 成对:中间任何一步抛出都不许把在途计数留高(否则空闲自停永远等不到)
            if (a.cancelled) return -1;
            String accept = header(r.headers, "accept");
            boolean stream = accept != null && accept.toLowerCase(Locale.ROOT).contains("text/event-stream");
            c = (HttpURLConnection) new URL("http://127.0.0.1:" + ep.port + rest).openConnection();
            a.conn = c;
            if (a.cancelled) return -1;
            c.setConnectTimeout(CONNECT_MS);
            c.setReadTimeout(stream ? 0 : READ_MS);
            c.setInstanceFollowRedirects(false);
            c.setUseCaches(false);
            try {
                c.setRequestMethod(r.method);
            } catch (ProtocolException e) {
                sink.error("bad_path", "method not supported by this platform");
                return -1;
            }
            c.setRequestProperty("Authorization", "Bearer " + ep.token);
            for (String k : PASS_REQUEST) {
                String v = header(r.headers, k);
                if (v != null && !v.isEmpty() && v.indexOf('\n') < 0 && v.indexOf('\r') < 0) c.setRequestProperty(k, v);
            }
            if (body != null) {
                c.setDoOutput(true);
                c.setFixedLengthStreamingMode(body.length);
                try (OutputStream os = c.getOutputStream()) {
                    os.write(body);
                }
            }
            int status = c.getResponseCode();
            if (a.cancelled) return status;
            sink.head(status, responseHeaders(c));
            if (r.method.equals("HEAD") || status == 204 || status == 205 || status == 304) {
                sink.end();
                return status;
            }
            InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream();
            if (in == null) {
                sink.end();
                return status;
            }
            long total = 0;
            byte[] buf = new byte[BUF];
            try (InputStream s = in) {
                for (int n; (n = s.read(buf)) >= 0; ) {
                    if (a.cancelled) return status;
                    if (n == 0) continue;
                    total += n;
                    if (total > MAX_RESPONSE_BYTES) {
                        sink.error("too_large", "response over 256MB");
                        return status;
                    }
                    sink.chunk(buf, 0, n);
                }
            }
            if (!a.cancelled) sink.end();
            return status;
        } finally {
            try {
                if (c != null) c.disconnect();
            } finally {
                local.ended();
            }
        }
    }

    private static String header(Map<String, String> h, String name) {
        for (Map.Entry<String, String> e : h.entrySet()) {
            if (e.getKey() != null && e.getKey().equalsIgnoreCase(name)) return e.getValue();
        }
        return null;
    }

    private static Map<String, String> responseHeaders(HttpURLConnection c) {
        Map<String, String> out = new LinkedHashMap<>();
        Map<String, List<String>> all = c.getHeaderFields();
        for (String want : PASS_RESPONSE) {
            for (Map.Entry<String, List<String>> e : all.entrySet()) {
                if (e.getKey() != null && e.getKey().equalsIgnoreCase(want) && e.getValue() != null && !e.getValue().isEmpty()) {
                    out.put(want, e.getValue().get(0));
                }
            }
        }
        return out;
    }

    static byte[] readUpTo(InputStream in, int cap) throws IOException {
        if (in == null) return new byte[0];
        try (InputStream s = in) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            for (int n; out.size() < cap && (n = s.read(buf, 0, Math.min(buf.length, cap - out.size()))) > 0; ) out.write(buf, 0, n);
            return out.toByteArray();
        }
    }

    static String codeOf(byte[] body) {
        try {
            String c = new JSONObject(new String(body, StandardCharsets.UTF_8)).optString("code", "");
            return c.isEmpty() ? null : c;
        } catch (Exception e) {
            return null;
        }
    }
}
