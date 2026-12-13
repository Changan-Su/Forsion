package com.forsion.tangu.hands;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * 伴随包侧的**纯逻辑**半身(手机操控 T2):解析主包 exec 转来的 JSON、校验 op / 参数、校验 configure 文案。
 * 刻意不 import android.*(org.json 在测试里由 testImplementation 提供真实现),于是可 JUnit(HandsVerbsTest)。
 * 契约:Forsion-Genesis/tangu-agent/docs/phone-control.md §9.2、§9.5、§6。
 *
 * ⚠️ 伴随包只接受主包 claim 成功后转来的指令,但仍**不信任字段本身**:op / 参数一律在这里再校验一遍(§9.1)。
 */
final class HandsVerbs {
    private HandsVerbs() {}

    static final int PROTO = 2;

    /** 全部 T2 op。 */
    static final Set<String> OPS = set("observe", "tap", "type", "scroll", "key");
    static final Set<String> SCROLL_DIRS = set("up", "down", "left", "right");
    static final Set<String> KEYS = set("back", "home", "recents", "notifications");

    static final int MAX_TEXT = 5_000;

    /** configure 下发的 T2 文案键(§6)。伴随包除无障碍 label/description 外没有用户可见字面量。 */
    static final List<String> STRING_KEYS = Collections.unmodifiableList(Arrays.asList(
        "leaseTitle", "leaseBody", "leaseAllow", "leaseDeny", "pillLabel", "pillStop"));

    static final class Cmd {
        final String stage;
        final String op;
        final JSONObject args;
        final long deadline;
        final String runId;
        final String owner;
        final long generation;

        Cmd(String stage, String op, JSONObject args, long deadline, String acct, String runId, long generation) {
            this.stage = stage;
            this.op = op;
            this.args = args;
            this.deadline = deadline;
            this.runId = runId;
            this.owner = acct + "/" + runId;
            this.generation = generation;
        }
    }

    /** 账号键格式:32–64 位小写十六进制(sha256 截断)。 */
    private static final java.util.regex.Pattern ACCT = java.util.regex.Pattern.compile("^[0-9a-f]{32,64}$");

    static String acct(String s) {
        return s != null && ACCT.matcher(s).matches() ? s : null;
    }

    // Reject pre-v2 companions and any start-intent request. Only the five approved operations cross IPC.
    static Cmd parse(String json) {
        if (json == null) return null;
        try {
            JSONObject o = new JSONObject(json);
            String stage = o.optString("stage", "");
            String op = o.optString("op", "");
            if (!"lease".equals(stage) && !"run".equals(stage)) return null;
            if (!OPS.contains(op) || !(o.opt("args") instanceof JSONObject)) return null;
            if (!(o.opt("acct") instanceof String) || !(o.opt("runId") instanceof String)) return null;
            String acct = acct(o.getString("acct"));
            String runId = o.getString("runId");
            if (acct == null || !runId.matches("[A-Za-z0-9._:-]{1,128}") || ".".equals(runId) || "..".equals(runId)) return null;
            Object revision = o.opt("generation");
            if (!(revision instanceof Integer || revision instanceof Long) || o.getLong("generation") < 0) return null;
            return new Cmd(stage, op, o.getJSONObject("args"), o.getLong("deadline"), acct, runId, o.getLong("generation"));
        } catch (JSONException e) {
            return null;
        }
    }

    /**
     * 校验 configure 文案(§6):六个键齐全、非空、≤2000;leaseBody 必须含 {minutes}(时长由原生填,缺占位符拒收)。
     * 合格 → null;否则返回英文原因(仅进日志)。
     */
    static String checkStrings(Map<String, String> s) {
        for (String k : STRING_KEYS) {
            String v = s.get(k);
            if (v == null || v.trim().isEmpty()) return "missing string: " + k;
            if (v.length() > 2000) return "string too long: " + k;
        }
        if (!s.get("leaseBody").contains("{minutes}")) return "leaseBody must contain {minutes}";
        return null;
    }

    static String fillMinutes(String template, int minutes) {
        return template == null ? "" : template.replace("{minutes}", String.valueOf(minutes));
    }

    // ── 参数取值(执行时用;越界 / 类型错返回 null / 默认,由调用方决定回 invalid_args 还是兜底) ──

    /** 句柄索引(1 起);缺省 / 非法 → 0。 */
    static int handle(JSONObject a) {
        Object v = a.opt("node");
        if (v instanceof Integer || v instanceof Long) {
            long n = ((Number) v).longValue();
            return n >= 1 && n <= TreeSerializer.MAX_NODES ? (int) n : -1;
        }
        return 0;
    }

    static int obs(JSONObject a) {
        Integer n = intOrNull(a, "obs");
        return n == null ? -1 : n;
    }

    static Integer intOrNull(JSONObject a, String key) {
        Object v = a.opt(key);
        if (!(v instanceof Integer || v instanceof Long)) return null;
        long n = ((Number) v).longValue();
        return n >= 0 && n <= Integer.MAX_VALUE ? (int) n : null;
    }

    /** Never let malformed handles fall back to the focused field or a coordinate action. */
    static boolean validArgs(String op, JSONObject a) {
        boolean node = a.has("node");
        boolean observed = a.has("obs");
        if (observed && (obs(a) <= 0 || obs(a) > 1_000_000_000)) return false;
        if (node && (!observed || handle(a) <= 0)) return false;
        if (!node && observed && !"tap".equals(op)) return false;
        int count = (node ? 1 : 0) + (observed ? 1 : 0);
        switch (op) {
            case "observe":
                return a.length() == 0 || (a.length() == 1 && a.opt("screenshot") instanceof Boolean);
            case "tap":
                if (!observed) return false;
                if (a.opt("long") instanceof Boolean) count++;
                if (!node) {
                    Integer x = intOrNull(a, "x"), y = intOrNull(a, "y");
                    if (x == null || y == null || x > 20_000 || y > 20_000) return false;
                    count += 2;
                }
                return a.length() == count;
            case "type":
                if (a.opt("append") instanceof Boolean) count++;
                return text(a) != null && a.length() == count + 1;
            case "scroll":
                return scrollDir(a) != null && a.length() == count + 1;
            case "key":
                return key(a) != null && a.length() == 1;
            default: return false;
        }
    }

    static boolean staleCoordinates(JSONObject a, int currentObs) {
        return currentObs <= 0 || obs(a) != currentObs;
    }

    static boolean boolArg(JSONObject a, String key) {
        return a.optBoolean(key, false);
    }

    static String scrollDir(JSONObject a) {
        String d = a.optString("direction", "");
        return SCROLL_DIRS.contains(d) ? d : null;
    }

    static String key(JSONObject a) {
        String k = a.optString("key", "");
        return KEYS.contains(k) ? k : null;
    }

    static String text(JSONObject a) {
        Object v = a.opt("text");
        if (!(v instanceof String)) return null;
        String s = (String) v;
        return s.length() > MAX_TEXT ? null : s;
    }

    @SafeVarargs
    private static <T> Set<T> set(T... xs) {
        return Collections.unmodifiableSet(new HashSet<>(Arrays.asList(xs)));
    }

}
