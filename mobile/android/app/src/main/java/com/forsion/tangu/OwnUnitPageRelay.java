package com.forsion.tangu;

import fi.iki.elonen.NanoHTTPD;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/** An origin for a single open viewer. The device page receives neither the account bearer nor the caller ticket. */
final class OwnUnitPageRelay extends NanoHTTPD {
    interface Credentials {
        String account();
        String caller(boolean force) throws UnitError;
    }

    private final String upstream;
    private final String mount;
    private final String account;
    private final Credentials credentials;
    private final Set<HttpURLConnection> connections = ConcurrentHashMap.newKeySet();
    private volatile boolean closed;

    OwnUnitPageRelay(String apiBase, String id, Credentials credentials) {
        super("127.0.0.1", 0);
        if (RelayPaths.checkApiBase(apiBase) == null || !RelayPaths.isUnitId(id)) throw new IllegalArgumentException("Invalid Unit endpoint");
        this.credentials = credentials;
        this.account = credentials.account();
        if (account == null || account.isEmpty()) throw new IllegalStateException("Sign in to open the device");
        upstream = apiBase + "/units/" + id + "/proxy";
        mount = "/" + UUID.randomUUID() + "/api/units/" + id + "/proxy/";
    }

    private String origin() { return "http://127.0.0.1:" + getListeningPort(); }
    String pageUrl() { return origin() + mount; }

    private static Response message(Response.Status status) {
        Response r = newFixedLengthResponse(status, "text/plain", status.getDescription());
        r.closeConnection(true);
        r.addHeader("Cache-Control", "no-store");
        return r;
    }

    @Override public Response serve(IHTTPSession request) {
        Map<String, String> headers = request.getHeaders();
        String origin = headers.get("origin");
        String uri = request.getUri();
        if (!("127.0.0.1:" + getListeningPort()).equals(headers.get("host")) || !uri.startsWith(mount)
                || (origin != null && !origin.equals(origin())) || "cross-site".equals(headers.get("sec-fetch-site"))
                || headers.containsKey("service-worker")) return message(Response.Status.FORBIDDEN);
        if (closed || !account.equals(credentials.account())) return message(Response.Status.UNAUTHORIZED);
        String method = request.getMethod().name();
        if (!method.matches("GET|HEAD|POST|PUT|PATCH|DELETE")) return message(Response.Status.METHOD_NOT_ALLOWED);
        String path = uri.substring(mount.length() - 1);
        // NanoHTTPD has already decoded the path once. Reject ambiguous segments before constructing the fixed upstream URL.
        for (String part : path.split("/", -1)) {
            if (part.equals(".") || part.equals("..") || part.contains("%") || part.contains("\\") || part.matches(".*[\\p{Cntrl}].*"))
                return message(Response.Status.BAD_REQUEST);
        }
        if (path.contains("//")) return message(Response.Status.BAD_REQUEST);
        boolean noBody = method.equals("GET") || method.equals("HEAD");
        if (headers.containsKey("transfer-encoding")) return message(Response.Status.LENGTH_REQUIRED);
        long size;
        try { size = Long.parseLong(headers.containsKey("content-length") ? headers.get("content-length") : "0"); }
        catch (NumberFormatException e) { return message(Response.Status.BAD_REQUEST); }
        if (size < 0 || size > 10 * 1024 * 1024 || (noBody && size != 0)) return message(Response.Status.BAD_REQUEST);
        boolean cookies = NoCookieJar.enter();
        HttpURLConnection connection = null;
        try {
            String rawPath = new URI(null, null, path, null).toASCIIString();
            String query = request.getQueryParameterString();
            String target = rawPath + (query == null || query.isEmpty() ? "" : "?" + query);
            URI url = new URI(upstream + target);
            if (url.getRawFragment() != null) return message(Response.Status.BAD_REQUEST);
            boolean callerPath = path.equals("/engine") || path.startsWith("/engine/") || path.startsWith("/unit/remote-access");
            if (callerPath && !RelayPaths.checkPath(target)) return message(Response.Status.BAD_REQUEST);
            byte[] body = null;
            if (!noBody && (size > 0 || method.matches("POST|PUT|PATCH"))) {
                body = new byte[(int) size];
                for (int offset = 0; offset < body.length; ) {
                    int n = request.getInputStream().read(body, offset, body.length - offset);
                    if (n < 0) throw new IOException("Incomplete body");
                    offset += n;
                }
            }
            int status;
            byte[] denial = null;
            for (int attempt = 0; ; attempt++) {
                String caller = callerPath ? credentials.caller(attempt != 0) : null;
                if (closed || !account.equals(credentials.account())) return message(Response.Status.UNAUTHORIZED);
                connection = (HttpURLConnection) new URL(url.toASCIIString()).openConnection();
                connections.add(connection);
                if (closed) return message(Response.Status.SERVICE_UNAVAILABLE);
                connection.setRequestMethod(method);
                connection.setConnectTimeout(8000);
                connection.setReadTimeout(90000);
                connection.setUseCaches(false);
                connection.setInstanceFollowRedirects(false);
                connection.setRequestProperty("Authorization", "Bearer " + account);
                if (callerPath) {
                    if (caller == null || caller.isEmpty()) return message(Response.Status.FORBIDDEN);
                    connection.setRequestProperty("X-Forsion-Caller", caller);
                }
                for (String key : new String[]{"accept", "content-type"}) {
                    if (headers.containsKey(key)) connection.setRequestProperty(key, headers.get(key));
                }
                if (body != null) {
                    connection.setDoOutput(true);
                    connection.setFixedLengthStreamingMode(body.length);
                    try (OutputStream out = connection.getOutputStream()) { out.write(body); }
                }
                status = connection.getResponseCode();
                if (status / 100 == 3 && status != 304) return message(Response.Status.SERVICE_UNAVAILABLE);
                if (callerPath && status == 403 && attempt == 0) {
                    byte[] error = UnitRelay.readUpTo(connection.getErrorStream(), UnitRelay.ERROR_PEEK);
                    String code = UnitRelay.codeOf(error);
                    if ("UNIT_CALLER_INVALID".equals(code) || "UNIT_CALLER_EXPIRED".equals(code)) {
                        disconnect(connection);
                        connection = null;
                        continue;
                    }
                    denial = error;
                }
                break;
            }
            final int responseStatus = status;
            final HttpURLConnection active = connection;
            Response.IStatus code = new Response.IStatus() {
                public int getRequestStatus() { return responseStatus; }
                public String getDescription() { return responseStatus + " Unit"; }
            };
            String mime = connection.getContentType();
            InputStream in = method.equals("HEAD") || status == 204 || status == 304 ? null
                    : denial != null ? new ByteArrayInputStream(denial) : status >= 400 ? connection.getErrorStream() : connection.getInputStream();
            Response result;
            if (in == null) result = newFixedLengthResponse(code, mime, (InputStream) null, 0);
            else {
                result = new Response(code, mime, in, -1) {
                    @Override protected void send(OutputStream out) {
                        try { super.send(out); } finally { disconnect(active); }
                    }
                };
            }
            for (String key : new String[]{"Content-Security-Policy", "X-Content-Type-Options", "Content-Disposition"}) {
                String value = active.getHeaderField(key);
                if (value != null) result.addHeader(key, value);
            }
            result.addHeader("Cache-Control", "no-store");
            result.addHeader("Referrer-Policy", "no-referrer");
            result.closeConnection(true);
            if (in != null) connection = null; // response now owns the connection
            return result;
        } catch (UnitError e) {
            return message(UnitError.AUTH_EXPIRED.equals(e.code) ? Response.Status.UNAUTHORIZED : Response.Status.SERVICE_UNAVAILABLE);
        } catch (Exception e) {
            return message(Response.Status.SERVICE_UNAVAILABLE);
        } finally {
            if (connection != null) disconnect(connection);
            NoCookieJar.exit(cookies);
        }
    }

    @Override protected boolean useGzipWhenAccepted(Response r) { return false; }
    private void disconnect(HttpURLConnection c) { connections.remove(c); c.disconnect(); }
    @Override public void stop() {
        closed = true;
        for (HttpURLConnection c : connections) disconnect(c);
        super.stop();
    }
}
