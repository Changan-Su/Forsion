package com.forsion.tangu;

import org.junit.Test;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import static org.junit.Assert.*;

public class OwnUnitPageRelayTest {
    private static final String ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
    private static final class Credentials implements OwnUnitPageRelay.Credentials {
        int renewals;
        String token = "fixture-account";
        public String account() { return token; }
        public String caller(boolean force) {
            if (force) renewals++;
            return renewals > 0 ? "fixture-renewed" : "fixture-phone";
        }
    }
    @Test public void ownershipBoundPageLoadsAssetsAndPostsToTheSelectedEngine() throws Exception {
        AtomicReference<MiniHttp.Req> last = new AtomicReference<>();
        Credentials credentials = new Credentials();
        try (MiniHttp cloud = new MiniHttp((req, res) -> {
            last.set(req);
            byte[] bytes = (req.target.endsWith("/proxy/") ? "<html>My Unit</html>" : "ok").getBytes(StandardCharsets.UTF_8);
            res.start(200, Collections.singletonMap("Content-Type", "text/plain"), bytes.length).write(bytes);
        })) {
            OwnUnitPageRelay relay = new OwnUnitPageRelay("http://127.0.0.1:" + cloud.port() + "/api", ID, credentials);
            relay.start();
            try {
                UnitHttp client = new UnitHttp.UrlConnection();
                String page = relay.pageUrl();
                assertEquals("<html>My Unit</html>", client.send("GET", page, Collections.emptyMap(), null).body);
                assertEquals("/api/units/" + ID + "/proxy/", last.get().target);
                assertEquals("Bearer fixture-account", last.get().headers.get("authorization"));
                assertFalse(last.get().headers.containsKey("x-forsion-caller"));
                assertEquals(200, client.send("GET", page + "assets/view.js", Collections.emptyMap(), null).status);
                assertEquals("/api/units/" + ID + "/proxy/assets/view.js", last.get().target);
                String json = "{\"title\":\"test\"}";
                assertEquals(200, client.send("POST", page + "engine/agent/sessions?q=test%20name",
                        Collections.singletonMap("Content-Type", "application/json"), json).status);
                assertEquals("POST", last.get().method);
                assertEquals(json, last.get().body);
                assertEquals("/api/units/" + ID + "/proxy/engine/agent/sessions?q=test%20name", last.get().target);
                assertEquals("fixture-phone", last.get().headers.get("x-forsion-caller"));
                credentials.token = "different-account";
                assertEquals(401, client.send("GET", page, Collections.emptyMap(), null).status);
            } finally { relay.stop(); }
        }
    }

    @Test public void retriesRejectedCallerTicketOnceAndPreservesDeviceDenials() throws Exception {
        Credentials credentials = new Credentials();
        try (MiniHttp cloud = new MiniHttp((req, res) -> {
            boolean policy = req.target.endsWith("/denied");
            boolean valid = "fixture-renewed".equals(req.headers.get("x-forsion-caller"));
            String reply = policy ? "{\"code\":\"REMOTE_SESSIONS_OFF\"}" :
                    valid ? req.body : "{\"code\":\"UNIT_CALLER_EXPIRED\"}";
            byte[] bytes = reply.getBytes(StandardCharsets.UTF_8);
            res.start(valid && !policy ? 200 : 403, Collections.singletonMap("Content-Type", "application/json"), bytes.length).write(bytes);
        })) {
            OwnUnitPageRelay relay = new OwnUnitPageRelay("http://127.0.0.1:" + cloud.port() + "/api", ID, credentials);
            relay.start();
            try {
                UnitHttp client = new UnitHttp.UrlConnection();
                String root = relay.pageUrl() + "engine/agent/";
                UnitHttp.Resp reply = client.send("POST", root + "sessions", Collections.emptyMap(), "fixture-body");
                assertEquals(200, reply.status);
                assertEquals("fixture-body", reply.body);
                UnitHttp.Resp denied = client.send("GET", root + "denied", Collections.emptyMap(), null);
                assertEquals(403, denied.status);
                assertEquals("REMOTE_SESSIONS_OFF", denied.code());
                assertEquals(1, credentials.renewals);
            } finally { relay.stop(); }
        }
    }

    @Test public void streamArrivesBeforeTheNextEvent() throws Exception {
        CountDownLatch firstSeen = new CountDownLatch(1);
        try (MiniHttp cloud = new MiniHttp((req, res) -> {
            OutputStream out = res.start(200, Collections.singletonMap("Content-Type", "text/event-stream"), -1);
            out.write("data: first\n\n".getBytes(StandardCharsets.UTF_8)); out.flush();
            if (firstSeen.await(3, TimeUnit.SECONDS)) out.write("data: last\n\n".getBytes(StandardCharsets.UTF_8));
        })) {
            OwnUnitPageRelay relay = new OwnUnitPageRelay("http://127.0.0.1:" + cloud.port() + "/api", ID, new Credentials());
            relay.start();
            try {
                HttpURLConnection c = (HttpURLConnection) new URL(relay.pageUrl() + "engine/agent/stream").openConnection();
                c.setReadTimeout(5000);
                try (BufferedReader reader = new BufferedReader(new InputStreamReader(c.getInputStream(), StandardCharsets.UTF_8))) {
                    assertEquals("data: first", reader.readLine());
                    firstSeen.countDown();
                    assertEquals("", reader.readLine());
                    assertEquals("data: last", reader.readLine());
                } finally { c.disconnect(); }
            } finally { relay.stop(); }
        }
    }
}
