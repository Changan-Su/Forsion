package com.forsion.tangu;

import static org.junit.Assert.*;
import android.app.Application;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Collections;
import java.util.concurrent.CopyOnWriteArrayList;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 34, application = Application.class)
public class PhoneClaimLocalTest {
    @Test public void claimedRunStaysOnOneLoopbackEngineUntilResult() throws Exception {
        List<MiniHttp.Req> requests = new CopyOnWriteArrayList<>();
        try (MiniHttp http = new MiniHttp((req, res) -> {
            requests.add(req);
            byte[] bytes = "{\"ok\":true,\"nonce\":\"test-nonce\",\"execMs\":20000}".getBytes(StandardCharsets.UTF_8);
            res.start(200, Collections.emptyMap(), bytes.length).write(bytes);
        })) {
            int[] refs = new int[2];
            UnitRelay.Local local = new UnitRelay.Local() {
                public UnitRelay.Endpoint acquire(boolean write) {
                    assertFalse(write);
                    refs[0]++;
                    return new UnitRelay.Endpoint(http.port(), "test-local");
                }
                public void ended() { refs[1]++; }
            };
            Application app = RuntimeEnvironment.getApplication();
            try (PhoneClaim wire = PhoneClaim.openLocal(app, local, "run:1", "cc_1")) {
                PhoneClaim.Claimed claimed = wire.claim("digest");
                assertNotNull(claimed);
                assertEquals(20000, claimed.execMs);
                assertTrue(wire.commit(claimed.nonce));
                wire.result(claimed.nonce, new JSONObject().put("ok", true));
                assertArrayEquals(new int[]{1,0}, refs);
            }
            assertArrayEquals(new int[]{1,1}, refs);
            try (PhoneClaim abort = PhoneClaim.openLocal(app, local, "run:1", null)) {
                assertNotNull(abort);
                abort.abort();
            }
            assertArrayEquals(new int[]{2,2}, refs);
            assertEquals(4, requests.size());
            for (int i = 0; i < requests.size(); i++) {
                MiniHttp.Req r = requests.get(i);
                assertEquals("POST", r.method);
                assertEquals("Bearer test-local", r.headers.get("authorization"));
                assertEquals("/agent/runs/run%3A1/" + (i == 3 ? "abort" : "inquiries/cc_1"), r.target);
                if (i < 3) assertEquals(new String[]{"claim", "commit", "result"}[i], new JSONObject(r.body).getString("phase"));
            }
            assertNull(PhoneClaim.openLocal(app, null, "run", "cc_2"));
            assertNull(PhoneClaim.openLocal(app, new UnitRelay.Local() {
                public UnitRelay.Endpoint acquire(boolean write) { return null; }
                public void ended() { fail("Nothing acquired"); }
            }, "run", "cc_2"));
        }
    }
}
