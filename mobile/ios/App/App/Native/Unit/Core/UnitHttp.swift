import Foundation

/// A URLSession that shares nothing with the rest of the app: no cookies, no cache, no stored credentials. The web view's
/// cookies may belong to another account. Redirects are not followed, so a token never goes to a host the server names.
final class UnitSession: NSObject, URLSessionDataDelegate {
    /// Called in order on the queue the session was made with.
    struct Handlers {
        let head: (HTTPURLResponse) -> Void
        let data: (Data) -> Void
        let done: (Error?) -> Void
    }

    private let queue: DispatchQueue
    private var handlers: [Int: Handlers] = [:]
    private lazy var session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.httpCookieAcceptPolicy = .never
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.waitsForConnectivity = false
        // The default of 4 would let a few open event streams block everything else.
        config.httpMaximumConnectionsPerHost = 2 * UnitRelay.maxConcurrent
        let calls = OperationQueue()
        calls.maxConcurrentOperationCount = 1
        calls.underlyingQueue = queue
        return URLSession(configuration: config, delegate: self, delegateQueue: calls)
    }()

    /// `queue` must be serial.
    init(queue: DispatchQueue) {
        self.queue = queue
    }

    /// Call on `queue`.
    func start(_ request: URLRequest, _ handler: Handlers) -> URLSessionDataTask {
        let task = session.dataTask(with: request)
        handlers[task.taskIdentifier] = handler
        task.resume()
        return task
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        guard let response = response as? HTTPURLResponse else { return completionHandler(.cancel) }
        handlers[dataTask.taskIdentifier]?.head(response)
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        handlers[dataTask.taskIdentifier]?.data(data)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        handlers.removeValue(forKey: task.taskIdentifier)?.done(error)
    }
}

struct UnitResponse {
    let status: Int
    let body: Data
    /// The server's clock (`Date` header). A ticket's life is counted from it, so a wrong phone clock does no harm.
    let date: Date?

    var json: [String: Any]? { try? JSONSerialization.jsonObject(with: body) as? [String: Any] }

    /// `code` of an error answer. nil when there is none, as in the HTML 404 of a server without the route.
    var code: String? { Self.code(of: body) }

    func string(_ key: String) -> String { json?[key] as? String ?? "" }

    static func code(of body: Data) -> String? {
        let object = try? JSONSerialization.jsonObject(with: body) as? [String: Any]
        guard let code = object?["code"] as? String, !code.isEmpty else { return nil }
        return code
    }
}

/// The small requests about the identity: register, rotate, get a ticket, delete.
protocol UnitHttp {
    /// Blocks until answered. Throws only when there was no answer.
    func send(_ method: String, _ url: String, headers: [String: String], body: Data?) throws -> UnitResponse
}

/// Never call from the main thread.
final class URLSessionUnitHttp: UnitHttp {
    static let maxBody = 64 * 1024

    private let queue = DispatchQueue(label: "forsion.unit.identity-http")
    private lazy var session = UnitSession(queue: queue)
    private let timeout: TimeInterval

    init(timeout: TimeInterval = 15) {
        self.timeout = timeout
    }

    func send(_ method: String, _ url: String, headers: [String: String], body: Data?) throws -> UnitResponse {
        guard let target = URL(string: url) else { throw URLError(.badURL) }
        var request = URLRequest(url: target, timeoutInterval: timeout)
        request.httpMethod = method
        headers.forEach { request.setValue($1, forHTTPHeaderField: $0) }
        request.httpBody = body

        let answered = DispatchSemaphore(value: 0)
        var head: HTTPURLResponse?
        var received = Data()
        var failure: Error?
        queue.async { [self] in
            var task: URLSessionDataTask?
            task = session.start(request, .init(
                head: { head = $0 },
                data: { data in
                    received.append(data)
                    if received.count > Self.maxBody { task?.cancel() }
                },
                done: { error in
                    failure = error
                    answered.signal()
                }
            ))
        }
        answered.wait()
        if let failure { throw failure }
        guard let head else { throw URLError(.badServerResponse) }
        return UnitResponse(status: head.statusCode, body: received,
                            date: head.value(forHTTPHeaderField: "Date").flatMap(Self.dates.date))
    }

    private static let dates: DateFormatter = {
        let format = DateFormatter()
        format.locale = Locale(identifier: "en_US_POSIX")
        format.timeZone = TimeZone(identifier: "GMT")
        format.dateFormat = "EEE, dd MMM yyyy HH:mm:ss 'GMT'"
        return format
    }()
}

/// How a failure is written to the log: its kind only. A description may quote the request.
func kind(of error: Error) -> String {
    if let keychain = error as? KeychainError { return "keychain \(keychain.status)" }
    let error = error as NSError
    return "\(error.domain) \(error.code)"
}
