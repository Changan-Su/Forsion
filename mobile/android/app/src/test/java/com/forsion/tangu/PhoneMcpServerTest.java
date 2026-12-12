package com.forsion.tangu;

import static org.junit.Assert.*;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.HashSet;
import java.util.Set;

/** JVM contract with phoneMcp.ts. Only the device executor is simulated. */
public class PhoneMcpServerTest {
    private static final Path MANIFEST = Paths.get("../../../tangu-agent/src/contracts/phoneMcp.json");
    private static final String VERSION = "2025-06-18";
    private final Set<String> revoked = new HashSet<>();
    private final PhoneMcpServer server = new PhoneMcpServer(revoked::add);
    private PhoneMcpServer.Executor executor = (cmd, active) -> { throw new AssertionError("Unexpected action: " + cmd.op); };
    private int seq;

    private JSONObject send(String run, String owner, JSONObject request) throws Exception {
        String ack = "cc_" + ++seq;
        String body = new JSONObject().put("v", 1).put("ns", "phone").put("op", "mcp")
            .put("runId", run).put("ackId", ack).put("args", request)
            .put("target", new JSONObject().put("kind", "origin")).toString();
        PhoneVerbs.Command cmd = PhoneVerbs.parseCommand(run, ack, body);
        assertNotNull(cmd);
        return server.dispatch(cmd, owner, () -> Files.newInputStream(MANIFEST), (action, active) -> {
            assertEquals(run, action.runId);
            assertEquals(ack, action.ackId);
            assertEquals(body, action.body);
            return executor.perform(action, active);
        });
    }

    private static JSONObject request(String method) throws Exception {
        return new JSONObject().put("jsonrpc", "2.0").put("method", method)
            .put("id", "rpc-id").put("params", new JSONObject());
    }

    private static JSONObject call(String name, Object args) throws Exception {
        return request("tools/call").put("params", new JSONObject().put("name", name).put("arguments", args));
    }

    private static JSONObject rpc(JSONObject receipt) throws Exception {
        assertTrue(receipt.getBoolean("ok"));
        JSONObject message = new JSONObject(receipt.getString("text"));
        assertEquals("2.0", message.getString("jsonrpc"));
        assertTrue(message.has("id"));
        return message;
    }

    private static JSONObject result(JSONObject receipt) throws Exception {
        JSONObject message = rpc(receipt);
        assertEquals("rpc-id", message.getString("id"));
        assertFalse(message.has("error"));
        return message.getJSONObject("result");
    }

    private static void error(JSONObject receipt, int code) throws Exception {
        JSONObject message = rpc(receipt);
        assertFalse(message.has("result"));
        assertEquals(code, message.getJSONObject("error").getInt("code"));
        if (code == -32600) assertTrue(message.isNull("id"));
        else assertEquals("rpc-id", message.getString("id"));
    }

    private void ready(String run, String owner) throws Exception {
        JSONObject init = request("initialize").put("params", new JSONObject().put("protocolVersion", VERSION)
            .put("clientInfo", new JSONObject().put("name", "tangu-agent").put("version", "1.0"))
            .put("capabilities", new JSONObject()));
        JSONObject reply = result(send(run, owner, init));
        assertEquals(VERSION, reply.getString("protocolVersion"));
        assertNotNull(reply.getJSONObject("capabilities").getJSONObject("tools"));
        error(send(run, owner, request("tools/list")), -32002);
        JSONObject notification = new JSONObject().put("jsonrpc", "2.0").put("method", "notifications/initialized");
        JSONObject receipt = send(run, owner, notification);
        assertTrue(receipt.getBoolean("ok"));
        assertFalse(receipt.has("text"));
    }

    @Test public void initializationAndSharedCatalog() throws Exception {
        error(send("a", "engine", request("tools/list")), -32002);
        error(send("a", "engine", request("initialize").put("params", new JSONObject().put("protocolVersion", "old"))), -32602);
        ready("a", "engine");
        JSONArray tools = result(send("a", "engine", request("tools/list"))).getJSONArray("tools");
        String manifest = new String(Files.readAllBytes(MANIFEST), StandardCharsets.UTF_8);
        assertEquals(new JSONArray(manifest).toString(), tools.toString());
        assertEquals(5, tools.length());
        Set<String> ops = new HashSet<>();
        for (int i = 0; i < tools.length(); i++) {
            JSONObject tool = tools.getJSONObject(i);
            assertTrue(tool.getString("name").startsWith("phone_"));
            ops.add(tool.getString("name").substring(6));
            assertFalse(tool.getJSONObject("inputSchema").getBoolean("additionalProperties"));
        }
        assertEquals(PhoneVerbs.UI_OPS, ops);
    }

    @Test public void runAndOwnerIsolationAndShutdown() throws Exception {
        JSONObject observe = call("phone_observe", new JSONObject());
        ready("a", "first");
        error(send("b", "first", observe), -32002);
        error(send("a", "other", observe), -32002);
        error(send("a", null, observe), -32600);
        ready("b", "other");
        server.end("a");
        error(send("a", "first", observe), -32002);
        result(send("b", "other", request("tools/list")));
        ready("a", "replacement");
        error(send("a", "first", observe), -32002);
        server.clear();
        error(send("a", "replacement", observe), -32002);
        error(send("b", "other", observe), -32002);
    }

    @Test public void malformedMessagesNeverReachTheExecutor() throws Exception {
        ready("a", "engine");
        error(send("a", "engine", request("tools/list").put("jsonrpc", "1.0")), -32600);
        error(send("a", "engine", request("tools/list").put("id", 7)), -32600);
        error(send("a", "engine", request("notifications/initialized")), -32600);
        error(send("a", "engine", request("unknown")), -32601);
        error(send("a", "engine", call("phone_launch", new JSONObject())), -32602);
        error(send("a", "engine", call("other_tap", new JSONObject())), -32602);
        error(send("a", "engine", call("phone_type", new JSONArray())), -32602);
        error(send("a", "engine", call("phone_key", JSONObject.NULL)), -32602);
    }

    @Test public void allFiveActionsPreserveArgumentsAndSeparateImagesFromText() throws Exception {
        ready("a", "engine");
        action("observe", new JSONObject().put("screenshot", true));
        action("tap", new JSONObject().put("node", 3).put("obs", 1));
        action("type", new JSONObject().put("text", "Hello 世界").put("append", true));
        action("scroll", new JSONObject().put("direction", "down"));
        action("key", new JSONObject().put("key", "back"));
    }

    private void action(String op, JSONObject args) throws Exception {
        boolean screenshot = "observe".equals(op);
        executor = (cmd, active) -> {
            assertEquals(op, cmd.op);
            assertEquals(args.toString(), cmd.args.toString());
            JSONObject answer = new JSONObject().put("ok", true).put("text", "obs 2").put("verified", true);
            if (screenshot) answer.put("image", "aW1hZ2U=");
            return answer;
        };
        JSONObject receipt = send("a", "engine", call("phone_" + op, args));
        assertEquals(screenshot, receipt.has("image"));
        if (screenshot) assertEquals("aW1hZ2U=", receipt.getString("image"));
        assertFalse(receipt.getString("text").contains("aW1hZ2U="));
        JSONObject reply = result(receipt);
        assertFalse(reply.getBoolean("isError"));
        assertTrue(reply.getJSONObject("structuredContent").getBoolean("verified"));
        JSONArray content = reply.getJSONArray("content");
        assertEquals(1, content.length());
        assertEquals("text", content.getJSONObject(0).getString("type"));
        assertEquals("obs 2", content.getJSONObject(0).getString("text"));
    }

    @Test public void actionFailureOversizeAndExpiryAreDistinct() throws Exception {
        ready("a", "engine");
        JSONObject observe = call("phone_observe", new JSONObject());
        executor = (cmd, active) -> new JSONObject().put("ok", false).put("code", "locked").put("private", "hidden");
        JSONObject failed = result(send("a", "engine", observe));
        assertTrue(failed.getBoolean("isError"));
        assertEquals("locked", failed.getJSONObject("structuredContent").getString("code"));
        assertFalse(failed.toString().contains("hidden"));
        executor = (cmd, active) -> new JSONObject().put("ok", true).put("text", "x".repeat(48001));
        error(send("a", "engine", observe), -32000);
        executor = (cmd, active) -> null;
        assertNull(send("a", "engine", observe));
    }

    @Test public void newTopicAndStopRevokeEvenAnAlreadyQueuedCall() throws Exception {
        ready("one", "engine");
        executor = (cmd, active) -> {
            assertTrue(active.getAsBoolean());
            ready("one", "engine");
            assertFalse(active.getAsBoolean());
            assertTrue(revoked.contains("one"));
            return new JSONObject().put("ok", true).put("text", "stale");
        };
        assertNull(send("one", "engine", call("phone_observe", new JSONObject())));
        executor = (cmd, active) -> {
            assertTrue(active.getAsBoolean());
            server.end("one");
            assertFalse(active.getAsBoolean());
            return new JSONObject().put("ok", true);
        };
        assertNull(send("one", "engine", call("phone_observe", new JSONObject())));
    }
}
