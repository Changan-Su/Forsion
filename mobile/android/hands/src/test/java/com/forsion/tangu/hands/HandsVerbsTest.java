package com.forsion.tangu.hands;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.json.JSONObject;
import org.junit.Test;

import java.util.HashMap;
import java.util.Map;

/**
 * HandsVerbs 纯逻辑单测(JVM):exec json 解析、configure 文案校验(含 {minutes})、参数取值。
 * 契约 §9.2、§9.5、§6。
 */
public class HandsVerbsTest {

    private JSONObject command(String stage) throws Exception {
        return new JSONObject().put("stage", stage).put("generation", 7).put("op", "tap").put("deadline", 123)
            .put("runId", "run-1").put("acct", "0123456789abcdef0123456789abcdef")
            .put("args", new JSONObject().put("node", 3).put("obs", 7));
    }

    @Test
    public void parseStages() throws Exception {
        HandsVerbs.Cmd lease = HandsVerbs.parse(command("lease").toString());
        assertNotNull(lease);
        assertEquals("lease", lease.stage);
        assertEquals(123, lease.deadline);
        assertEquals(7, lease.generation);
        JSONObject missing = command("lease");
        missing.remove("generation");
        assertNull(HandsVerbs.parse(missing.toString()));
        assertNull(HandsVerbs.parse(command("run").put("generation", -1).toString()));
        HandsVerbs.Cmd run = HandsVerbs.parse(command("run").toString());
        assertNotNull(run);
        assertEquals("tap", run.op);
        assertEquals(3, HandsVerbs.handle(run.args));
        assertEquals(7, HandsVerbs.obs(run.args));
        assertEquals(lease.owner, run.owner);
        assertNull(HandsVerbs.parse(command("start").toString()));
        assertNull(HandsVerbs.parse(command("run").put("op", "launch").toString()));
        assertNull(HandsVerbs.parse("not json"));
        assertNull(HandsVerbs.parse(null));
    }

    @Test
    public void cancellationOvertakingBinderRequestCannotAuthorizeButSameRunCanStartNewTopic() throws Exception {
        LeaseState state = new LeaseState();
        JSONObject request = command("lease").put("generation", state.gen());
        state.revoke();
        HandsVerbs.Cmd stale = HandsVerbs.parse(request.toString());
        assertTrue(!state.grantIf(stale.generation, 1, stale.deadline, stale.owner));
        HandsVerbs.Cmd fresh = HandsVerbs.parse(request.put("generation", state.gen()).toString());
        assertEquals(stale.runId, fresh.runId);
        assertTrue(state.grantIf(fresh.generation, 2, fresh.deadline, fresh.owner));
        assertTrue(!state.valid(3, stale.owner, stale.generation));
    }

    @Test
    public void accountAndRunBothRequired() throws Exception {
        JSONObject op = command("lease");
        String owner = HandsVerbs.parse(op.toString()).owner;
        assertTrue(!owner.equals(HandsVerbs.parse(op.put("runId", "run-2").toString()).owner));
        assertNull(HandsVerbs.parse(command("lease").put("acct", "0123").toString()));
        assertNull(HandsVerbs.parse(command("run").put("runId", "").toString()));
        op.remove("runId");
        assertNull(HandsVerbs.parse(op.toString()));
    }

    @Test
    public void checkStringsRequiresMinutes() {
        Map<String, String> s = new HashMap<>();
        s.put("leaseTitle", "T");
        s.put("leaseBody", "For 10 minutes"); // 缺 {minutes}
        s.put("leaseAllow", "Allow");
        s.put("leaseDeny", "Not now");
        s.put("pillLabel", "Operating");
        s.put("pillStop", "Stop");
        assertEquals("leaseBody must contain {minutes}", HandsVerbs.checkStrings(s));
        s.put("leaseBody", "For {minutes} minutes Tangu can act.");
        assertNull(HandsVerbs.checkStrings(s));
        assertEquals("For 10 minutes Tangu can act.", HandsVerbs.fillMinutes(s.get("leaseBody"), 10));
    }

    @Test
    public void checkStringsMissingKey() {
        Map<String, String> s = new HashMap<>();
        s.put("leaseTitle", "T");
        assertTrue(HandsVerbs.checkStrings(s).startsWith("missing string"));
    }

    @Test
    public void argValidation() throws Exception {
        JSONObject a = new JSONObject();
        a.put("direction", "down");
        assertEquals("down", HandsVerbs.scrollDir(a));
        a.put("direction", "diagonal");
        assertNull(HandsVerbs.scrollDir(a));

        JSONObject k = new JSONObject();
        k.put("key", "back");
        assertEquals("back", HandsVerbs.key(k));
        k.put("key", "power");
        assertNull(HandsVerbs.key(k));

        JSONObject h = new JSONObject();
        h.put("node", 0);
        assertEquals(-1, HandsVerbs.handle(h)); // 0 不是合法句柄(1 起)
        h.put("node", 300);
        assertEquals(-1, HandsVerbs.handle(h)); // 越界
        h.put("node", 5);
        assertEquals(5, HandsVerbs.handle(h));
        assertEquals(0, HandsVerbs.handle(new JSONObject())); // 缺省 = 无句柄
    }

    @Test
    public void rejectAmbiguousOrMalformedArgumentsBeforeConsent() throws Exception {
        JSONObject handle = new JSONObject().put("node", 2);
        assertTrue(!HandsVerbs.validArgs("tap", handle));
        assertTrue(HandsVerbs.validArgs("tap", handle.put("obs", 1)));
        assertTrue(!HandsVerbs.validArgs("tap", handle.put("x", 0).put("y", 10)));
        assertTrue(!HandsVerbs.validArgs("type", new JSONObject().put("node", "3").put("obs", 1).put("text", "abc")));
        assertTrue(!HandsVerbs.validArgs("tap", new JSONObject().put("x", 4294967297L).put("y", 12)));
        assertTrue(!HandsVerbs.validArgs("observe", new JSONObject().put("screenshot", "true")));
        assertTrue(HandsVerbs.validArgs("observe", new JSONObject().put("screenshot", true)));
        assertTrue(HandsVerbs.validArgs("scroll", new JSONObject().put("direction", "up")));
        assertTrue(HandsVerbs.validArgs("key", new JSONObject().put("key", "home")));
    }

    @Test
    public void coordinatesRequirePositiveCurrentObservation() throws Exception {
        JSONObject xy = new JSONObject().put("x", 540).put("y", 610);
        assertTrue(!HandsVerbs.validArgs("tap", xy));
        assertTrue(HandsVerbs.staleCoordinates(xy, 7));
        assertTrue(!HandsVerbs.validArgs("tap", xy.put("obs", 0)));
        assertTrue(HandsVerbs.staleCoordinates(xy, 0));
        assertTrue(HandsVerbs.validArgs("tap", xy.put("obs", 7)));
        assertTrue(!HandsVerbs.staleCoordinates(xy, 7));
        assertTrue(HandsVerbs.staleCoordinates(xy, 8));
        assertTrue(HandsVerbs.staleCoordinates(xy, -1));
        assertTrue(!HandsVerbs.validArgs("tap", xy.put("obs", -1)));
        assertTrue(!HandsVerbs.validArgs("tap", xy.put("obs", 1_000_000_001)));
        assertTrue(!HandsVerbs.validArgs("tap", xy.put("obs", "7")));
    }

    @Test
    public void oversizeTextRejected() throws Exception {
        StringBuilder big = new StringBuilder();
        for (int i = 0; i < HandsVerbs.MAX_TEXT + 100; i++) big.append('x');
        JSONObject a = new JSONObject();
        a.put("text", big.toString());
        assertNull(HandsVerbs.text(a));
        assertNull(HandsVerbs.text(new JSONObject()));
    }
}
