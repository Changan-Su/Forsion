import XCTest
@testable import UnitCore

/// The relay against a real HTTP server standing in for the tunnel. What counts is what the server received.
final class RelayTests: XCTestCase {
    static let unit = "0f8fad5b-d9cb-469f-a165-70867728950e"

    final class Recorder: UnitRelay.Sink {
        private let lock = NSLock()
        private var seen: [String] = []
        let closed = XCTestExpectation(description: "closed")
        var onEvent: ((String) -> Void)?
        var status: Int?
        var body = ""

        init() { closed.assertForOverFulfill = true }

        var events: [String] { lock.withLock { seen } }
        private func add(_ event: String) {
            lock.withLock { seen.append(event) }
            onEvent?(event)
        }

        func head(status: Int, headers: [String: String]) {
            self.status = status
            add("head:\(status):" + headers.sorted { $0.key < $1.key }.map { "\($0)=\($1)" }.joined(separator: ","))
        }
        func chunk(_ data: Data) {
            let text = String(decoding: data, as: UTF8.self)
            body += text
            add("chunk:\(text)")
        }
        func end() { add("end") }
        func error(_ code: String, _ message: String) { add("error:\(code)") }
        func close() { closed.fulfill() }
    }

    private let lock = NSLock()
    private var _received: [MiniServer.Request] = []
    private var received: [MiniServer.Request] { lock.withLock { _received } }
    private var streams: [MiniServer.Response] = []
    private var closedStreams = 0
    private var badTickets = 0
    private var tickets = 0
    private var forced = 0
    private var ticketError: Error?
    private var bearer: String? = "native-token"
    private var account = "a"
    private var onTicket: (() -> Void)?
    private var server: MiniServer!
    private var relay: UnitRelay!

    override func setUpWithError() throws {
        server = try MiniServer { [unowned self] in answer($0, $1) }
        relay = make(apiBase: "http://127.0.0.1:\(server.port)/api")
    }

    override func tearDown() {
        relay.cancelAll()
        _ = relay.inFlight
        server.stop()
    }

    private func make(apiBase: String?, patience: TimeInterval = 20, maxResponse: Int64 = 1 << 28) -> UnitRelay {
        UnitRelay(apiBase: apiBase, patience: patience, maxResponse: maxResponse, account: { [unowned self] in bearer.map { (account, $0) } }, ticket: { [unowned self] force, _ in
            onTicket?()
            return try lock.withLock {
                if let ticketError { throw ticketError }
                tickets += 1
                if force { forced += 1 }
                return "fuc1.ticket\(tickets)"
            }
        }, log: { _ in })
    }

    private func answer(_ request: MiniServer.Request, _ response: MiniServer.Response) {
        lock.withLock { _received.append(request) }
        let path = request.path.components(separatedBy: "/proxy").last!
        if path.hasPrefix("/engine/events") {
            response.head(200, ["Content-Type": "text/event-stream", "X-Internal": "leak"])
            response.write("data: one\n\n")
            lock.withLock { streams.append(response) }
            response.onClose = { [unowned self] in lock.withLock { closedStreams += 1 } }
            return
        }
        switch path {
        case "/engine/slow":
            response.head(200, ["Content-Type": "application/json"])
            for step in 1...4 {
                DispatchQueue.global().asyncAfter(deadline: .now() + 0.6 * Double(step)) {
                    response.write("\(step)")
                    if step == 4 { response.end() }
                }
            }
        case "/engine/silent": lock.withLock { streams.append(response) }
        case "/engine/redirect": response.head(302, ["Location": "http://127.0.0.1:\(server.port)/stolen", "Content-Length": "0"]); response.end()
        case "/engine/empty": response.head(204); response.end()
        case "/engine/long-403": response.json(403, #"{"code":"OTHER","x":"\#(String(repeating: "x", count: 100_000))"}"#)
        case "/engine/forbidden": response.json(403, #"{"code":"REMOTE_SESSIONS_OFF"}"#)
        default:
            let bad = lock.withLock { badTickets > 0 ? { badTickets -= 1; return true }() : false }
            if bad { return response.json(403, #"{"code":"UNIT_CALLER_EXPIRED"}"#) }
            response.json(200, #"{"ok":true}"#, ["Set-Cookie": "x=1; Path=/"])
        }
    }

    private func request(_ id: String, _ path: String = "/engine/x", unit: String = RelayTests.unit, method: String = "GET",
                         headers: [String: String] = [:], body: String? = nil) -> UnitRelay.Request {
        .init(id: id, unitId: unit, path: path, method: method, headers: headers, body: body)
    }

    private func run(_ request: UnitRelay.Request, on other: UnitRelay? = nil) -> Recorder {
        let sink = Recorder()
        (other ?? relay).start(request, sink)
        wait(for: [sink.closed], timeout: 15)
        return sink
    }

    /// Opens an event stream and waits for its first chunk.
    private func open(_ id: String, on other: UnitRelay? = nil) -> Recorder {
        let sink = Recorder(), first = expectation(description: "first chunk")
        sink.onEvent = { if $0.hasPrefix("chunk") { first.fulfill() } }
        (other ?? relay).start(request(id, "/engine/events", headers: ["Accept": "text/event-stream"]), sink)
        wait(for: [first], timeout: 15)
        sink.onEvent = nil
        return sink
    }

    private func until(_ what: String, _ condition: () -> Bool) {
        let limit = Date().addingTimeInterval(5)
        while !condition(), Date() < limit { usleep(20_000) }
        XCTAssertTrue(condition(), what)
    }

    func testHeadersAreBuiltFromNothing() {
        let sink = run(request("r1", "/engine/runs?a=%2e%2e/b", method: "POST", headers: [
            "Accept": "application/json", "content-type": "application/json", "Authorization": "Bearer decoy",
            "X-Forsion-Caller": "forged", "x-forsion-remote-caller": "forged", "Cookie": "c=1",
        ], body: #"{"a":1}"#))
        XCTAssertEqual(sink.events, ["head:200:content-type=application/json", #"chunk:{"ok":true}"#, "end"])
        XCTAssertEqual(received.count, 1)
        let got = received[0]
        XCTAssertEqual(got.method, "POST")
        XCTAssertEqual(got.path, "/api/units/\(Self.unit)/proxy/engine/runs?a=%2e%2e/b")
        XCTAssertEqual(got.body, #"{"a":1}"#)
        XCTAssertEqual(got.headers["authorization"], "Bearer native-token")
        XCTAssertEqual(got.headers["x-forsion-caller"], "fuc1.ticket1")
        XCTAssertEqual(got.headers["content-type"], "application/json")
        XCTAssertNil(got.headers["x-forsion-remote-caller"])
        XCTAssertNil(got.headers["cookie"])
    }

    func testRefusedBeforeAnythingIsSent() {
        for path in ["/engine/../unit/mcp", "/unit/mcp", "/engine/%2e%2e/x", "//evil.test/x", "/engine#x", "/engine/x y"] {
            XCTAssertEqual(run(request("p", path)).events, ["error:bad_path"], path)
        }
        XCTAssertEqual(run(request("u", unit: Self.unit.uppercased())).events, ["error:bad_path"])
        XCTAssertEqual(run(request("phone", unit: UnitRelay.phoneEngineId)).events, ["error:bad_path"])
        XCTAssertEqual(run(request("m", method: "TRACE")).events, ["error:bad_path"])
        XCTAssertEqual(run(request("", "/engine/x")).events, ["error:bad_path"])
        XCTAssertEqual(run(request("g", body: "x")).events, ["error:bad_path"])
        XCTAssertEqual(run(request("b", method: "POST", body: String(repeating: "x", count: UnitRelay.maxRequestBody + 1))).events, ["error:too_large"])
        XCTAssertEqual(run(request("n"), on: make(apiBase: nil)).events, ["error:caller_unsupported"])
        XCTAssertEqual(tickets, 0)
        XCTAssertTrue(received.isEmpty)
    }

    func testNoTicketNoRequest() {
        for (code, told) in [("network", "network"), ("server_503", "network"), ("server_429", "network"), ("auth_expired", "auth_expired"),
                             ("server_401", "auth_expired"), ("caller_unsupported", "caller_unsupported"),
                             ("caller_unavailable", "caller_unavailable"), ("storage", "caller_unavailable")] {
            ticketError = UnitError(code, "x")
            XCTAssertEqual(run(request("t")).events, ["error:\(told)"], code)
        }
        ticketError = nil
        bearer = nil
        XCTAssertEqual(run(request("s")).events, ["error:caller_unavailable"])
        XCTAssertTrue(received.isEmpty)
    }

    func testRefusedTicketIsReplacedOnce() {
        badTickets = 1
        XCTAssertEqual(run(request("t1")).events, ["head:200:content-type=application/json", #"chunk:{"ok":true}"#, "end"])
        XCTAssertEqual(received.map { $0.headers["x-forsion-caller"] }, ["fuc1.ticket1", "fuc1.ticket2"])
        XCTAssertEqual(forced, 1)
        badTickets = 5
        let sink = run(request("t2"))
        XCTAssertEqual(sink.status, 403)
        XCTAssertTrue(sink.body.contains("UNIT_CALLER_EXPIRED"))
        XCTAssertEqual(received.count, 4)
    }

    func testOtherRefusalsArePassedOn() {
        let sink = run(request("f1", "/engine/forbidden", method: "POST", body: "{}"))
        XCTAssertEqual(sink.events, ["head:403:content-type=application/json", #"chunk:{"code":"REMOTE_SESSIONS_OFF"}"#, "end"])
        let long = run(request("f2", "/engine/long-403"))
        XCTAssertEqual(long.status, 403)
        XCTAssertEqual(long.body.count, UnitRelay.errorPeek)
        XCTAssertEqual(received.count, 2)
    }

    func testStreamArrivesPieceByPiece() {
        let sink = open("s1")
        XCTAssertEqual(sink.events, ["head:200:content-type=text/event-stream", "chunk:data: one\n\n"])
        XCTAssertEqual(received[0].headers["accept-encoding"], "identity")
        streams[0].write("data: two\n\n")
        streams[0].end()
        wait(for: [sink.closed], timeout: 10)
        XCTAssertEqual(sink.events.suffix(2), ["chunk:data: two\n\n", "end"])
    }

    func testCancelClosesTheConnection() {
        let sink = open("c1")
        relay.cancel("c1")
        wait(for: [sink.closed], timeout: 5)
        XCTAssertEqual(sink.events.count, 2, "nothing after cancelling")
        until("the server sees it") { lock.withLock { closedStreams == 1 } }
        XCTAssertEqual(relay.inFlight, 0)
    }

    func testAllSlotsComeBack() {
        let first = (0..<UnitRelay.maxConcurrent).map { open("a\($0)") }
        XCTAssertEqual(run(request("extra")).events, ["error:relay_busy"])
        relay.cancelAll()
        wait(for: first.map(\.closed), timeout: 10)
        XCTAssertEqual(relay.inFlight, 0)
        until("the server sees them") { lock.withLock { closedStreams == UnitRelay.maxConcurrent } }
        XCTAssertEqual(run(request("after")).status, 200)
        let second = open("b")
        relay.interruptAll("suspended")
        wait(for: [second.closed], timeout: 5)
        XCTAssertEqual(second.events.last, "error:network")
    }

    func testAccountChangedWhileGettingATicket() {
        onTicket = { [unowned self] in account = "b" }
        XCTAssertEqual(run(request("x", method: "POST", body: "{}")).events, ["error:network"])
        XCTAssertTrue(received.isEmpty)
    }

    /// Only silence counts against an answer, not how long it takes in all.
    func testSlowAnswerIsNotCutShort() {
        let hasty = make(apiBase: "http://127.0.0.1:\(server.port)/api", patience: 1)
        XCTAssertEqual(run(request("slow", "/engine/slow"), on: hasty).events.suffix(2), ["chunk:4", "end"])
    }

    func testDuplicateId() {
        let sink = open("dup")
        XCTAssertEqual(run(request("dup")).events, ["error:bad_path"])
        XCTAssertEqual(relay.inFlight, 1)
        relay.cancel("dup")
        wait(for: [sink.closed], timeout: 5)
    }

    /// The jar the web view shares with URLSession.shared is neither read nor written.
    func testCookiesAndRedirects() throws {
        let jar = HTTPCookieStorage.shared
        let url = URL(string: "http://127.0.0.1:\(server.port)/")!
        let cookie = try XCTUnwrap(HTTPCookie(properties: [.name: "stale", .value: "1", .domain: "127.0.0.1", .path: "/"]))
        jar.setCookie(cookie)
        defer { jar.cookies(for: url)?.forEach(jar.deleteCookie) }
        XCTAssertEqual(run(request("k")).status, 200)
        XCTAssertEqual(try URLSessionUnitHttp().send("GET", "http://127.0.0.1:\(server.port)/api/x", headers: [:], body: nil).status, 200)
        XCTAssertEqual(received.compactMap { $0.headers["cookie"] }, [])
        XCTAssertEqual(jar.cookies(for: url)?.map(\.name), ["stale"])
        XCTAssertEqual(run(request("rd", "/engine/redirect")).status, 302)
        XCTAssertEqual(received.count, 3)
        XCTAssertEqual(run(request("e", "/engine/empty")).events, ["head:204:", "end"])
        XCTAssertEqual(run(request("h", method: "HEAD")).events.last, "end")
    }

    func testPatience() {
        let hasty = make(apiBase: "http://127.0.0.1:\(server.port)/api", patience: 1, maxResponse: 1 << 28)
        let stream = open("quiet", on: hasty)
        XCTAssertEqual(run(request("json", "/engine/silent"), on: hasty).events, ["error:network"])
        XCTAssertEqual(run(request("sse", "/engine/silent", headers: ["accept": "text/event-stream"]), on: hasty).events, ["error:network"])
        XCTAssertEqual(hasty.inFlight, 1, "a quiet stream is left alone")
        streams[0].write("data: two\n\n")
        until("still open") { stream.events.last == "chunk:data: two\n\n" }
        hasty.cancelAll()
        let small = make(apiBase: "http://127.0.0.1:\(server.port)/api", maxResponse: 4)
        XCTAssertEqual(run(request("big"), on: small).events.last, "error:too_large")
        let nowhere = make(apiBase: "http://127.0.0.1:1/api")
        XCTAssertEqual(run(request("no"), on: nowhere).events, ["error:network"])
    }

    func testIdentityHttp() throws {
        let http = URLSessionUnitHttp(timeout: 1), base = "http://127.0.0.1:\(server.port)/api/units/x/proxy"
        XCTAssertThrowsError(try http.send("GET", base + "/engine/silent", headers: [:], body: nil))
        XCTAssertThrowsError(try http.send("GET", base + "/engine/long-403", headers: [:], body: nil), "over 64 KB")
        let answer = try http.send("GET", base + "/engine/forbidden", headers: ["Authorization": "Bearer x"], body: nil)
        XCTAssertEqual(answer.code, "REMOTE_SESSIONS_OFF")
        XCTAssertEqual(try http.send("GET", base + "/engine/redirect", headers: [:], body: nil).status, 302)
    }
}
