import Foundation
import Capacitor

/// Downloads a market package with the size limit enforced while it transfers (page side:
/// mobile/src/plugins/capacitorPluginFs.ts). Same calls and reasons as Android's MarketDownloadPlugin.kt and
/// CappedDownload.kt. The page cannot do it itself: neither GitHub nor the object store sends CORS headers for the app.
///
/// | method                        | result / reject                                                            |
/// |-------------------------------|----------------------------------------------------------------------------|
/// | download({id, url, maxBytes}) | {name, size}: file `name` in Caches. The reject message is the reason:     |
/// |                               | too large / HTTP 404 / timeout / stalled / insecure url / insecure redirect |
/// | discard({name})               | {}: deletes that file, once the page has read it                           |
/// Event `progress` {id, received, total}; total = -1 when the server gave no length.
///
/// The hosts are third parties: https only, on every redirect too, and no cookies or headers of ours.
@objc(MarketDownloadPlugin)
class MarketDownloadPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "MarketDownloadPlugin"
    let jsName = "ForsionMarketDownload"
    let pluginMethods: [CAPPluginMethod] = ["download", "discard"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }

    /// Upper bound for the limit the page may ask for (the installer asks for 25 MB).
    private static let maxCap = 64 * 1024 * 1024
    private static let prefix = "forsion-market-"
    private static let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]

    /// The session's callbacks run here too, one after another.
    private let queue: OperationQueue = {
        let queue = OperationQueue()
        queue.maxConcurrentOperationCount = 1
        return queue
    }()

    override func load() {
        // Left behind by an app that was killed half way: nothing else reads these names
        queue.addOperation {
            let names = (try? FileManager.default.contentsOfDirectory(atPath: Self.caches.path)) ?? []
            for name in names where name.hasPrefix(Self.prefix) { try? FileManager.default.removeItem(at: Self.caches.appendingPathComponent(name)) }
        }
    }

    @objc func download(_ call: CAPPluginCall) {
        let id = call.getString("id") ?? ""
        let maxBytes = call.getInt("maxBytes") ?? 0
        guard maxBytes > 0, maxBytes <= Self.maxCap else { return call.reject("invalid maxBytes", "bad_request") }
        guard let url = URL(string: call.getString("url") ?? ""), CappedTransfer.allowed(url) else { return call.reject("insecure url", "bad_url") }
        let name = Self.prefix + UUID().uuidString.lowercased() + ".zip"
        let transfer = CappedTransfer(file: Self.caches.appendingPathComponent(name), maxBytes: maxBytes) { [weak self] received, total in
            self?.notifyListeners("progress", data: ["id": id, "received": received, "total": total])
        } done: { result in
            switch result {
            case .success(let size): call.resolve(["name": name, "size": size])
            case .failure(let failure): call.reject(failure.reason, failure.code)
            }
        }
        transfer.start(url, on: queue)
    }

    @objc func discard(_ call: CAPPluginCall) {
        let name = call.getString("name") ?? ""
        // Only names made above: the value becomes part of a path
        if name.range(of: "^forsion-market-[0-9a-f-]{36}\\.zip$", options: .regularExpression) != nil {
            try? FileManager.default.removeItem(at: Self.caches.appendingPathComponent(name))
        }
        call.resolve()
    }
}

/// One response streamed into `file`, which exists afterwards only if `done` got a success.
private final class CappedTransfer: NSObject, URLSessionDataDelegate {
    struct Failure: Error {
        let code: String
        let reason: String
    }

    private static let maxRedirects = 5
    private let file: URL
    private let maxBytes: Int
    private let progress: (Int, Int) -> Void
    private let done: (Result<Int, Failure>) -> Void
    private var handle: FileHandle?
    private var failure: Failure?
    private var received = 0
    private var total = -1
    private var encoded = false
    private var redirects = 0
    private var lastSent = Date.distantPast

    init(file: URL, maxBytes: Int, progress: @escaping (Int, Int) -> Void, done: @escaping (Result<Int, Failure>) -> Void) {
        self.file = file
        self.maxBytes = maxBytes
        self.progress = progress
        self.done = done
    }

    static func allowed(_ url: URL) -> Bool {
        url.scheme?.lowercased() == "https" && !(url.host ?? "").isEmpty && url.user == nil && url.password == nil
    }

    func start(_ url: URL, on queue: OperationQueue) {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForRequest = 20 // silence, before the answer or between two pieces of it
        let session = URLSession(configuration: config, delegate: self, delegateQueue: queue)
        var request = URLRequest(url: url)
        request.setValue("identity", forHTTPHeaderField: "Accept-Encoding") // so the count is the bytes on the wire
        session.dataTask(with: request).resume()
        session.finishTasksAndInvalidate()
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        redirects += 1
        if redirects > Self.maxRedirects {
            failure = Failure(code: "redirects", reason: "too many redirects")
        } else if !(request.url.map(Self.allowed) ?? false) {
            failure = Failure(code: "bad_url", reason: "insecure redirect")
        }
        if failure != nil { task.cancel() }
        completionHandler(failure == nil ? request : nil)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        total = response.expectedContentLength > 0 ? Int(response.expectedContentLength) : -1
        // Asked not to, but a server may compress anyway: the length is then not that of the bytes received here
        encoded = (response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Encoding").map { $0.lowercased() != "identity" } ?? false
        if failure == nil {
            if !(200..<300).contains(status) {
                failure = Failure(code: "http", reason: "HTTP \(status)")
            } else if total > maxBytes {
                failure = Failure(code: "too_large", reason: "too large")
            } else {
                do {
                    try Data().write(to: file)
                    handle = try FileHandle(forWritingTo: file)
                } catch {
                    failure = Failure(code: "io", reason: "io: \(error.localizedDescription)")
                }
            }
        }
        completionHandler(failure == nil ? .allow : .cancel)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard failure == nil else { return }
        received += data.count
        if received > maxBytes {
            failure = Failure(code: "too_large", reason: "too large") // before the write: the disk never holds more
            return dataTask.cancel()
        }
        do {
            try handle?.write(contentsOf: data)
        } catch {
            failure = Failure(code: "io", reason: "io: \(error.localizedDescription)")
            return dataTask.cancel()
        }
        if Date().timeIntervalSince(lastSent) >= 0.12 {
            lastSent = Date()
            progress(received, total)
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        do { try handle?.close() } catch { failure = failure ?? Failure(code: "io", reason: "io: \(error.localizedDescription)") }
        if failure == nil, let error {
            let timedOut = (error as? URLError)?.code == .timedOut
            failure = timedOut
                ? (handle == nil ? Failure(code: "timeout", reason: "timeout") : Failure(code: "stalled", reason: "stalled"))
                : Failure(code: "io", reason: "io: \(error.localizedDescription)")
        }
        if failure == nil, total >= 0, !encoded, received != total { failure = Failure(code: "io", reason: "truncated") }
        if failure == nil, handle == nil { failure = Failure(code: "io", reason: "io: no response") }
        if let failure {
            try? FileManager.default.removeItem(at: file)
            done(.failure(failure))
        } else {
            done(.success(received))
        }
    }
}
