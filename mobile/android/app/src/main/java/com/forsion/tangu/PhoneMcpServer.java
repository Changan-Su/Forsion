package com.forsion.tangu;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;

/** Embedded MCP server. Each message arrives via a separately claimed local command.
 * A session belongs to one run and one engine instance. No listener or exported URI. */
final class PhoneMcpServer {
    static final String VERSION = "2025-06-18";
    interface Catalog { InputStream open() throws Exception; }
    interface Executor { JSONObject perform(PhoneVerbs.Command cmd, BooleanSupplier active) throws Exception; }

    private enum Phase { INITIALIZING, READY }
    private static final class Session {
        final String owner;
        volatile boolean active = true;
        Phase phase = Phase.INITIALIZING;
        Session(String owner) { this.owner = owner; }
    }
    private final Map<String, Session> sessions = new LinkedHashMap<>();
    private final Consumer<String> revoke;

    PhoneMcpServer(Consumer<String> revoke) { this.revoke = revoke; }

    synchronized void end(String run) {
        Session previous = sessions.remove(run);
        if (previous != null) {
            previous.active = false;
            revoke.accept(run);
        }
    }

    synchronized void clear() {
        for (Session s : sessions.values()) s.active = false;
        sessions.clear();
    }

    JSONObject dispatch(PhoneVerbs.Command cmd, String owner, Catalog catalog, Executor executor) throws Exception {
        JSONObject request = cmd.args;
        String method = request.optString("method", "");
        Object id = request.opt("id");
        boolean notification = "notifications/initialized".equals(method);
        if (owner == null || !"2.0".equals(request.opt("jsonrpc"))
                || (notification ? request.has("id") : !(id instanceof String) || ((String) id).length() > 128)) {
            return error(JSONObject.NULL, -32600, "Invalid request");
        }
        JSONObject params = request.optJSONObject("params");
        final Session session;
        synchronized (this) {
            if ("initialize".equals(method)) {
                if (params == null || !VERSION.equals(params.opt("protocolVersion"))) {
                    return error(id, -32602, "Unsupported protocol version");
                }
                if (sessions.size() >= 64 && !sessions.containsKey(cmd.runId)) {
                    return error(id, -32000, "Too many phone sessions");
                }
                // A user can start a new topic without changing the run ID.
                end(cmd.runId);
                sessions.put(cmd.runId, new Session(owner));
                return reply(id, new JSONObject().put("protocolVersion", VERSION)
                    .put("serverInfo", new JSONObject().put("name", "forsion-hands").put("version", "1.0.0"))
                    .put("capabilities", new JSONObject().put("tools", new JSONObject())));
            }
            session = sessions.get(cmd.runId);
            if (session == null || !session.owner.equals(owner)) return error(id, -32002, "Initialize this run first");
            if (notification) {
                session.phase = Phase.READY;
                return new JSONObject().put("ok", true);
            }
            if (session.phase != Phase.READY) return error(id, -32002, "Client not ready");
        }
        if ("tools/list".equals(method)) {
            try (InputStream in = catalog.open(); ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
                byte[] buf = new byte[4096];
                for (int n; (n = in.read(buf)) > 0;) bytes.write(buf, 0, n);
                return reply(id, new JSONObject().put("tools", new JSONArray(bytes.toString(StandardCharsets.UTF_8.name()))));
            }
        }
        if (!"tools/call".equals(method)) return error(id, -32601, "Unknown method");
        String name = params == null ? "" : params.optString("name", "");
        JSONObject args = params == null ? null : params.optJSONObject("arguments");
        if (!name.startsWith("phone_") || !PhoneVerbs.UI_OPS.contains(name.substring(6)) || args == null) {
            return error(id, -32602, "Invalid phone tool or arguments");
        }
        JSONObject res = executor.perform(new PhoneVerbs.Command(cmd.runId, cmd.ackId, cmd.body, name.substring(6), args), () -> session.active);
        if (!session.active || res == null) return null; // abort or expiry, never replay
        JSONObject details = new JSONObject();
        for (String key : new String[]{"code", "error", "verified", "app"}) {
            if (res.has(key)) details.put(key, res.get(key));
        }
        JSONObject content = new JSONObject().put("type", "text").put("text", res.optString("text", ""));
        JSONObject out = reply(id, new JSONObject().put("content", new JSONArray().put(content))
            .put("isError", !res.optBoolean("ok", false)).put("structuredContent", details));
        // Image stays outside JSON-RPC text for the engine's bounded, untrusted image channel.
        if (res.has("image")) out.put("image", res.get("image"));
        return out;
    }

    private static JSONObject error(Object id, int code, String message) throws Exception {
        return envelope(id, "error", new JSONObject().put("code", code).put("message", message));
    }
    private static JSONObject reply(Object id, JSONObject result) throws Exception {
        return envelope(id, "result", result);
    }
    private static JSONObject envelope(Object id, String field, JSONObject value) throws Exception {
        String text = new JSONObject().put("jsonrpc", "2.0").put("id", id).put(field, value).toString();
        if (text.length() > 48000) return error(id, -32000, "Result too large. Observe again.");
        return new JSONObject().put("ok", true).put("text", text);
    }
}
