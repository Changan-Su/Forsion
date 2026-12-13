package com.forsion.tangu;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.IBinder;
import android.os.ParcelFileDescriptor;
import android.os.RemoteException;
import android.provider.Settings;
import android.util.Log;

import com.forsion.tangu.hands.IHands;
import com.forsion.tangu.hands.IHandsListener;

import org.json.JSONObject;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.function.BooleanSupplier;

/**
 * 主包对伴随包(com.forsion.tangu.hands)的客户端(手机操控 T2,契约 §9.1)。
 *
 * 职责:判 hands 状态(装没装 / 签名 / 无障碍 / proto)、懒绑定 bridge、转交 T2 指令、拉截图字节、
 * 收急停回调后用主包自持 token 直接 abort(不依赖 JS 活着)。
 *
 * ⚠️ 绑定前先 checkSignatures(主包, hands):签名不符绝不绑(否则等于把 T2 指令喂给冒名伴随包)。
 * 租约限本机引擎的一个 run。endRun 只清对应 run，登出 / 关闭总开关清全部；
 * 伴随包从不接触网络或引擎凭据。断连时记下待撤销状态，重连后先撤销再转交动作。
 */
final class HandsClient {
    private static final String TAG = "PhoneControl";
    static final String HANDS_PKG = "com.forsion.tangu.hands";
    private static final String BRIDGE = HANDS_PKG + ".HandsBridgeService";
    private static final String A11Y_COMPONENT = HANDS_PKG + "/" + HANDS_PKG + ".HandsAccessibilityService";

    /** 与 §6 status.hands 的取值一一对应。 */
    enum State { MISSING, SIGNATURE_MISMATCH, DISABLED, PROTO_MISMATCH, READY }

    private final Context ctx;
    private volatile IHands binder;
    private static final int HANDS_PROTO = 2; // single-run consent and scoped stop callbacks
    private volatile String configureJson; // 最近一次 T2 文案(绑定成功后补推)
    // Only Hands actions enter this lane. T1 commands and unrelated run completions never replace it.
    private volatile String driverRunId;
    private boolean awaitingConsent;
    private long leaseGeneration = -1;
    private volatile boolean closed;
    private volatile CountDownLatch bindLatch;
    /** 欠伴随包的 cancelAll(没绑上时记账,绑上 / 转交前先还)。 */
    private final PhoneVerbs.PendingCancel pendingCancel = new PhoneVerbs.PendingCancel();

    /** ⚠️ 必须强引用持有:SharedPreferences 只弱引用监听器,局部 lambda 会被 GC 掉、从此不再回调。 */
    private final SharedPreferences.OnSharedPreferenceChangeListener tokenWatch = (prefs, key) -> {
        if (key == null || NativeConfig.TOKEN_KEY.equals(key)) {
            new Thread(this::cancelAll, "hands-cancel").start(); // 回调在主线程,binder 调用挪出去
        }
    };

    HandsClient(Context context) {
        this.ctx = context.getApplicationContext();
        // 登出(Preferences.remove)/ 换号 / 启动续期换新 token 都会写这个键 → 撤租约(下一条 T2 op 重新征得同意)。
        ctx.getSharedPreferences(NativeConfig.PREFS_GROUP, Context.MODE_PRIVATE)
            .registerOnSharedPreferenceChangeListener(tokenWatch);
    }

    // ───────────────────────────── 状态判定(§9.1) ─────────────────────────────

    /** 判定顺序即契约 §6:没装 → 签名不符 → 无障碍没开 → proto 不一致 → 就绪。 */
    State state() {
        if (!installed()) return State.MISSING;
        if (!signatureMatches()) return State.SIGNATURE_MISMATCH;
        if (!a11yEnabled()) return State.DISABLED;
        Integer proto = ensureProto();
        if (proto == null) return State.DISABLED; // 装了、无障碍开了,但 bridge 连不上 = 当前不可用
        if (proto != HANDS_PROTO) return State.PROTO_MISMATCH;
        return State.READY;
    }

    static String stateName(State s) {
        switch (s) {
            case MISSING: return "missing";
            case SIGNATURE_MISMATCH: return "signature_mismatch";
            case DISABLED: return "disabled";
            case PROTO_MISMATCH: return "proto_mismatch";
            default: return "ready";
        }
    }

    private boolean installed() {
        try {
            ctx.getPackageManager().getPackageInfo(HANDS_PKG, 0);
            return true;
        } catch (PackageManager.NameNotFoundException e) {
            return false;
        }
    }

    private boolean signatureMatches() {
        return ctx.getPackageManager().checkSignatures(ctx.getPackageName(), HANDS_PKG) == PackageManager.SIGNATURE_MATCH;
    }

    private boolean a11yEnabled() {
        try {
            if (Settings.Secure.getInt(ctx.getContentResolver(), Settings.Secure.ACCESSIBILITY_ENABLED, 0) != 1) {
                return false;
            }
            String enabled = Settings.Secure.getString(ctx.getContentResolver(),
                Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES);
            if (enabled == null) return false;
            for (String part : enabled.split(":")) {
                if (ComponentName.unflattenFromString(A11Y_COMPONENT).equals(ComponentName.unflattenFromString(part))) return true;
            }
            return false;
        } catch (RuntimeException e) {
            return false;
        }
    }

    // ───────────────────────────── 绑定 ─────────────────────────────

    private final ServiceConnection conn = new ServiceConnection() {
        @Override
        public void onServiceConnected(ComponentName name, IBinder service) {
            if (closed) return;
            IHands b = IHands.Stub.asInterface(service);
            try {
                b.registerListener(listener);
                if (configureJson != null) b.configure(configureJson);
            } catch (RemoteException | RuntimeException e) {
                Log.w(TAG, "[hands] register/configure on connect failed");
                dropBinder();
                CountDownLatch l = bindLatch;
                if (l != null) l.countDown();
                return;
            }
            // ⚠️ 欠着的 cancelAll 先还,**再**公开 binder:ensureBound 见 binder 非空就放行 exec,先公开就有指令抢在撤租约前面。
            //    还不上 → 不公开(exec 一律回 null = error),等下次重连再还。
            if (pendingCancel.settle(() -> sendCancel(b))) {
                binder = b;
            } else {
                Log.w(TAG, "[hands] pending cancelAll failed on connect; bridge withheld");
                dropBinder(); // 解绑,下次 ensureBound 重新绑、重新还
            }
            CountDownLatch l = bindLatch;
            if (l != null) l.countDown();
        }

        @Override
        public void onServiceDisconnected(ComponentName name) {
            binder = null;
        }
    };

    private final IHandsListener listener = new IHandsListener.Stub() {
        @Override
        public void onStop(String runId) {
            if (runId == null || !runId.equals(driverRunId)) return;
            endRun(runId);
            new Thread(() -> PhoneClaim.abortLocal(ctx, runId), "hands-abort").start();
        }
    };

    /** 懒绑定,最多等 timeoutMs。签名不符绝不绑。 */
    private boolean ensureBound(long timeoutMs) {
        if (closed) return false;
        if (binder != null) return true;
        if (!installed() || !signatureMatches()) return false;
        synchronized (this) {
            if (binder != null) return true;
            bindLatch = new CountDownLatch(1);
            try {
                Intent i = new Intent().setComponent(new ComponentName(HANDS_PKG, BRIDGE));
                boolean requested = ctx.bindService(i, conn, Context.BIND_AUTO_CREATE);
                if (!requested) {
                    try { ctx.unbindService(conn); } catch (RuntimeException ignored) { /* not bound */ }
                    return false;
                }
            } catch (RuntimeException e) {
                Log.w(TAG, "[hands] bind failed: " + e.getClass().getSimpleName());
                return false;
            }
        }
        try {
            bindLatch.await(timeoutMs, TimeUnit.MILLISECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
        return binder != null;
    }

    private Integer ensureProto() {
        if (!ensureBound(1500)) return null;
        IHands b = binder;
        if (b == null) return null;
        if (!pendingCancel.settle(() -> sendCancel(b))) { // 报 READY 之前先把欠的撤销还上
            dropBinder();
            return null;
        }
        try {
            JSONObject st = new JSONObject(b.status());
            int proto = st.optInt("proto", -1);
            if (proto == HANDS_PROTO && !st.optBoolean("a11yEnabled", false)) return null;
            return proto;
        } catch (Exception e) {
            return null;
        }
    }

    // ───────────────────────────── 转交指令 ─────────────────────────────

    /** 转交一条 exec(lease / run)。绑不上 / binder 死 → null(调用方回 error)。 */
    String exec(String json, BooleanSupplier active) {
        if (!ensureBound(2000)) return null;
        IHands b = binder;
        if (b == null) return null;
        if (!pendingCancel.settle(() -> sendCancel(b))) { // 转交任何指令之前,欠的撤销先还;还不上就不转交
            dropBinder();
            return null;
        }
        try {
            JSONObject request = new JSONObject(json);
            String runId = request.getString("runId");
            boolean lease = "lease".equals(request.getString("stage"));
            synchronized (this) {
                if (closed || !active.getAsBoolean()) return null;
                if (lease) {
                    JSONObject status = new JSONObject(b.status());
                    if (awaitingConsent || (driverRunId != null && !runId.equals(driverRunId)
                            && status.getBoolean("leased"))) {
                        return new JSONObject().put("granted", false).put("code", "busy").toString();
                    }
                    if (!active.getAsBoolean()) return null;
                    leaseGeneration = status.getLong("generation");
                    awaitingConsent = true;
                    driverRunId = runId;
                }
                if (!runId.equals(driverRunId)) return null;
                // Carry the same generation across consent and execution. A cancel that wins the IPC race
                // invalidates both stages in the companion before any UI or action is dispatched.
                request.put("generation", leaseGeneration);
            }
            // Never hold the monitor over IPC. endRun and the physical stop button must interrupt consent.
            String result;
            try {
                result = b.exec(request.toString());
            } finally {
                if (lease) synchronized (this) { awaitingConsent = false; }
            }
            if (!runId.equals(driverRunId)) {
                if (lease) sendCancel(b);
                return null;
            }
            return result;
        } catch (RemoteException | org.json.JSONException | RuntimeException e) {
            Log.w(TAG, "[hands] exec RemoteException: " + e.getClass().getSimpleName());
            dropBinder();
            return null;
        }
    }

    /**
     * binder 不能用了:清掉并**解绑**。⚠️ 只置 null 不解绑的话,连接其实还挂着,下次 bindService(同一个 conn)不会再回调
     * onServiceConnected,ensureBound 每次干等到超时 —— T2 从此一直不可用。解绑后伴随包的 bridge 随之销毁,租约一并没了(fail closed)。
     */
    private void dropBinder() {
        binder = null;
        try {
            ctx.unbindService(conn);
        } catch (RuntimeException ignored) {
            // 没绑着
        }
    }

    private static boolean sendCancel(IHands b) {
        try {
            b.cancelAll();
            return true;
        } catch (RemoteException | RuntimeException e) {
            Log.w(TAG, "[hands] cancelAll failed");
            return false;
        }
    }

    /** 拉 observe 时截好的图字节(经管道);token 对不上 / 无图 → null。 */
    byte[] readImage(String token) {
        IHands b = binder;
        if (b == null) return null;
        try {
            JSONObject o = new JSONObject();
            o.put("token", token);
            ParcelFileDescriptor pfd = b.readImage(o.toString());
            if (pfd == null) return null;
            try (ParcelFileDescriptor.AutoCloseInputStream in = new ParcelFileDescriptor.AutoCloseInputStream(pfd)) {
                java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                for (int n; (n = in.read(buf)) > 0; ) {
                    bos.write(buf, 0, n);
                    if (bos.size() > 3 * 1024 * 1024) return null; // 引擎上限 2.5MB,超了直接弃
                }
                return bos.toByteArray();
            }
        } catch (Exception e) {
            Log.w(TAG, "[hands] readImage failed: " + e.getClass().getSimpleName());
            return null;
        }
    }

    /** T2 文案:缓存并(已绑定则)立即下发。 */
    void configure(String json) {
        configureJson = json;
        IHands b = binder;
        if (b != null) {
            try {
                b.configure(json);
            } catch (RemoteException | RuntimeException e) {
                Log.w(TAG, "[hands] configure failed");
            }
        }
    }

    synchronized void close() {
        closed = true;
        ctx.getSharedPreferences(NativeConfig.PREFS_GROUP, Context.MODE_PRIVATE)
            .unregisterOnSharedPreferenceChangeListener(tokenWatch);
        cancelAll();
        dropBinder();
    }

    synchronized void endRun(String runId) {
        if (runId != null && runId.equals(driverRunId)) cancelAll();
    }

    synchronized void cancelAll() {
        driverRunId = null;
        leaseGeneration = -1;
        pendingCancel.owe();
        IHands b = binder;
        if (b != null && !pendingCancel.settle(() -> sendCancel(b))) dropBinder();
    }
}
