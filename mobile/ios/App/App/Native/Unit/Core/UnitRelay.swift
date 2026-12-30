import Foundation

/// Sends the page's requests to one of the account's computers, through the server's tunnel. Counterpart of Android's
/// UnitRelay.java; page side: mobile/src/unitRelay.ts.
///
///  1. The destination is put together here: `{apiBase}/units/{unitId}/proxy{path}`. If RelayPaths refuses it, nothing is sent.
///  2. Headers are built from nothing: the sign-in token and the ticket from native code, plus the page's content-type and
///     accept. Anything else the page passes is dropped.
///  3. Without a ticket nothing is sent; the page is told why (UnitError.relayCode).
///  4. 403 UNIT_CALLER_INVALID / _EXPIRED is tried once more with a new ticket, if the page has not seen a head yet.
///  5. At most 16 at a time, 10 MB up, 256 MB down. Bytes are passed on as they come.
///  6. The log has the id, method, status and duration, nothing of the path, the content or the headers.
final class UnitRelay {
    /// Everything about one request, in order, on the relay's queue. `close` comes last and exactly once.
    protocol Sink: AnyObject {
        func head(status: Int, headers: [String: String])
        func chunk(_ data: Data)
        func end()
        func error(_ code: String, _ message: String)
        func close()
    }

    struct Request {
        var id: String
        var unitId: String
        var path: String
        var method = "GET"
        var headers: [String: String] = [:]
        var body: String?
        var existingCallerOnly = false
    }

    static let maxConcurrent = 16
    static let maxRequestBody = 10 * 1024 * 1024
    static let errorPeek = 64 * 1024
    /// "This phone" on Android, where an engine can run on the device. iOS has none, and the server knows no such unit.
    static let phoneEngineId = "00000000-0000-4000-8000-000000000001"
    private static let methods: Set = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]

    private final class Exchange {
        let request: Request
        let sink: Sink
        /// Who was signed in when the page asked. The request is never sent for anybody else.
        let owner: String?
        let began = DispatchTime.now()
        var task: URLSessionDataTask?
        /// Sent a second time with a new ticket. What is left of the first answer no longer counts.
        var retried = false
        var status: Int?
        var received: Int64 = 0
        /// A first 403 is held back until its code is known.
        var refusal: (response: HTTPURLResponse, body: Data)?
        var deadline: DispatchWorkItem?

        init(_ request: Request, _ sink: Sink, owner: String?) {
            self.request = request
            self.sink = sink
            self.owner = owner
        }
    }

    private enum Ending {
        case end
        case failed(String, String)
        case cancelled
    }

    private let apiBase: String?
    private let account: () -> (key: String, token: String)?
    private let ticket: (_ force: Bool, _ existingOnly: Bool) throws -> String
    private let log: UnitLog
    private let patience: TimeInterval
    private let maxResponse: Int64

    /// All state below belongs to it. Tickets are fetched on `workers`, because that may wait for the network.
    private let queue = DispatchQueue(label: "forsion.unit.relay")
    private let workers = DispatchQueue(label: "forsion.unit.tickets", attributes: .concurrent)
    private lazy var session = UnitSession(queue: queue)
    private var active: [String: Exchange] = [:]

    /// `apiBase` nil: every request is answered `caller_unsupported`. `patience`: how long to wait for the head of an
    /// answer and, except in an event stream, for more of it.
    init(apiBase: String?, patience: TimeInterval = 120, maxResponse: Int64 = 256 * 1024 * 1024,
         account: @escaping () -> (key: String, token: String)?,
         ticket: @escaping (_ force: Bool, _ existingOnly: Bool) throws -> String, log: @escaping UnitLog) {
        self.apiBase = apiBase
        self.patience = patience
        self.maxResponse = maxResponse
        self.account = account
        self.ticket = ticket
        self.log = log
    }

    func start(_ request: Request, _ sink: Sink) {
        let owner = account()?.key
        queue.async { [self] in
            if request.id.isEmpty || active[request.id] != nil {
                sink.error("bad_path", "bad request id")
                return sink.close()
            }
            if active.count >= Self.maxConcurrent {
                sink.error("relay_busy", "too many relayed requests")
                return sink.close()
            }
            let exchange = Exchange(request, sink, owner: owner)
            active[request.id] = exchange
            if let refused = refusal(of: request) { return finish(exchange, refused) }
            fetchTicket(exchange, force: false)
        }
    }

    /// The page gave up on it: nothing more is passed on.
    func cancel(_ id: String) {
        queue.async { [self] in
            if let exchange = active[id] { finish(exchange, .cancelled) }
        }
    }

    /// The page that asked is gone.
    func cancelAll() {
        queue.async { [self] in active.values.forEach { finish($0, .cancelled) } }
    }

    /// The page is still there but the requests cannot go on; it hears `network` and tries again when it sees fit.
    func interruptAll(_ reason: String) {
        queue.async { [self] in active.values.forEach { finish($0, .failed(UnitError.network, reason)) } }
    }

    var inFlight: Int { queue.sync { active.count } }

    // MARK: - On `queue`

    private func isActive(_ exchange: Exchange) -> Bool { active[exchange.request.id] === exchange }

    private func refusal(of request: Request) -> Ending? {
        guard RelayPaths.check(unitId: request.unitId, path: request.path), Self.methods.contains(request.method),
              request.unitId != Self.phoneEngineId else { return .failed("bad_path", "outside the relay grammar") }
        if let body = request.body {
            if request.method == "GET" || request.method == "HEAD" { return .failed("bad_path", "GET/HEAD cannot carry a body") }
            if body.utf8.count > Self.maxRequestBody { return .failed("too_large", "request body over 10MB") }
        }
        return apiBase == nil ? .failed(UnitError.callerUnsupported, "no usable apiBase in this build") : nil
    }

    private func fetchTicket(_ exchange: Exchange, force: Bool) {
        workers.async { [self] in
            // Given up while it waited for a thread: do not register or ask for a ticket on its behalf.
            guard queue.sync(execute: { isActive(exchange) }) else { return }
            let result = Result { try ticket(force, exchange.request.existingCallerOnly) }
            queue.async { [self] in
                guard isActive(exchange) else { return }
                switch result {
                case .success(let ticket):
                    send(exchange, ticket)
                case .failure(let error):
                    let error = error as? UnitError ?? UnitError(UnitError.network, "ticket: unexpected failure")
                    finish(exchange, .failed(error.relayCode, error.message))
                }
            }
        }
    }

    private func send(_ exchange: Exchange, _ ticket: String) {
        let request = exchange.request
        guard let (key, token) = account() else { return finish(exchange, .failed(UnitError.callerUnavailable, "not signed in")) }
        guard key == exchange.owner else { return finish(exchange, .failed(UnitError.network, "the account changed")) }
        let target = "\(apiBase ?? "")/units/\(request.unitId)/proxy\(request.path)"
        // URL(string:) may repair what it is given; only what was checked may be sent.
        guard let url = URL(string: target), url.absoluteString == target else {
            return finish(exchange, .failed("bad_path", "outside the relay grammar"))
        }
        let accept = header("accept", in: request.headers)
        let stream = accept?.lowercased().contains("text/event-stream") == true
        // An event stream may be silent for as long as it likes, so only its head has a deadline.
        var outgoing = URLRequest(url: url, timeoutInterval: stream ? 7 * 24 * 3600 : patience)
        outgoing.httpMethod = request.method
        outgoing.httpBody = request.body.map { Data($0.utf8) }
        outgoing.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        outgoing.setValue(ticket, forHTTPHeaderField: "X-Forsion-Caller")
        outgoing.setValue(accept, forHTTPHeaderField: "Accept")
        outgoing.setValue(header("content-type", in: request.headers), forHTTPHeaderField: "Content-Type")
        if stream {
            // Undoing compression can hold events back.
            outgoing.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
            let deadline = DispatchWorkItem { [weak self, weak exchange] in
                guard let self, let exchange, self.isActive(exchange) else { return }
                self.finish(exchange, .failed(UnitError.network, "no answer"))
            }
            exchange.deadline = deadline
            queue.asyncAfter(deadline: .now() + patience, execute: deadline)
        }
        let attempt = exchange.retried
        let counts = { [self] in isActive(exchange) && exchange.retried == attempt }
        exchange.task = session.start(outgoing, .init(
            head: { [self] in if counts() { receive(exchange, $0) } },
            data: { [self] in if counts() { receive(exchange, $0) } },
            done: { [self] error in
                guard counts() else { return }
                if let error { return finish(exchange, .failed(UnitError.network, kind(of: error))) }
                if exchange.refusal != nil { return judge(exchange) }
                finish(exchange, .end)
            }
        ))
    }

    private func receive(_ exchange: Exchange, _ response: HTTPURLResponse) {
        exchange.deadline?.cancel()
        exchange.status = response.statusCode
        if response.statusCode == 403, !exchange.retried {
            exchange.refusal = (response, Data())
            return
        }
        exchange.sink.head(status: response.statusCode, headers: passedOn(response))
        if exchange.request.method == "HEAD" || [204, 205, 304].contains(response.statusCode) { finish(exchange, .end) }
    }

    private func receive(_ exchange: Exchange, _ data: Data) {
        if exchange.refusal != nil {
            exchange.refusal?.body.append(data)
            if exchange.refusal!.body.count >= Self.errorPeek { judge(exchange) }
            return
        }
        exchange.received += Int64(data.count)
        guard exchange.received <= maxResponse else { return finish(exchange, .failed("too_large", "response over 256MB")) }
        exchange.sink.chunk(data)
    }

    /// The first 403 is complete, or longer than any the server writes about a ticket.
    private func judge(_ exchange: Exchange) {
        guard let (response, body) = exchange.refusal else { return }
        exchange.refusal = nil
        if ["UNIT_CALLER_INVALID", "UNIT_CALLER_EXPIRED"].contains(UnitResponse.code(of: body)) {
            exchange.retried = true
            exchange.task?.cancel()
            return fetchTicket(exchange, force: true)
        }
        exchange.sink.head(status: response.statusCode, headers: passedOn(response))
        if !body.isEmpty { exchange.sink.chunk(body.prefix(Self.errorPeek)) }
        finish(exchange, .end)
    }

    private func finish(_ exchange: Exchange, _ ending: Ending) {
        guard isActive(exchange) else { return }
        active[exchange.request.id] = nil
        exchange.deadline?.cancel()
        exchange.task?.cancel()
        let result: String
        switch ending {
        case .end:
            exchange.sink.end()
            result = "\(exchange.status ?? 0)"
        case .failed(let code, let message):
            exchange.sink.error(code, message)
            result = code
        case .cancelled:
            result = "cancelled"
        }
        exchange.sink.close()
        let ms = (DispatchTime.now().uptimeNanoseconds - exchange.began.uptimeNanoseconds) / 1_000_000
        log("[relay] \(exchange.request.id) \(exchange.request.method) → \(result) in \(ms)ms")
    }

    private func header(_ name: String, in headers: [String: String]) -> String? {
        let value = headers.first { $0.key.lowercased() == name }?.value
        return value?.isEmpty == false && value?.utf8.contains(where: { $0 == 10 || $0 == 13 }) == false ? value : nil
    }

    private func passedOn(_ response: HTTPURLResponse) -> [String: String] {
        var headers: [String: String] = [:]
        for name in ["content-type", "content-disposition", "cache-control"] {
            headers[name] = response.value(forHTTPHeaderField: name)
        }
        return headers
    }
}
