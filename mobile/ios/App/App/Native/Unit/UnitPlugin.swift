import Capacitor
import os
import UIKit

/// This phone as a Unit: its identity, and requests to the account's own computers. Counterpart of Android's
/// UnitPlugin.java, without `openOwnPage`; page side: mobile/src/unitBridge.ts and unitRelay.ts.
///
/// | method             | answer                                                                    |
/// |--------------------|---------------------------------------------------------------------------|
/// | config()           | {apiBase} built into the app                                              |
/// | attach()           | {apiBase}; a new page is here, requests of the one before it are dropped   |
/// | status()           | {registered, unitId, name}, without the network                           |
/// | ensureRegistered() | {unitId, name, created}; codes in UnitError                               |
/// | forget({remote})   | {ok}                                                                      |
/// | request(opts, cb)  | cb is called with head / chunk / end / error                              |
/// | cancel({id})       | {ok}                                                                      |
///
/// The secrets and the ticket never appear in an answer or in the log.
@objc(UnitPlugin)
final class UnitPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "UnitPlugin"
    let jsName = "ForsionUnit"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "config", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "attach", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "ensureRegistered", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "forget", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "request", returnType: CAPPluginReturnCallback),
        CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise),
    ]

    private static let logger = Logger(subsystem: "com.forsion.tangu", category: "ForsionUnit")

    private let native = NativeConfig()
    private var registrar: UnitRegistrar!
    private var tokens: CallerTokens!
    private var relay: UnitRelay!
    /// Registering and forgetting wait for the network, one at a time.
    private let identityQueue = DispatchQueue(label: "forsion.unit.identity")
    private var observers: [NSObjectProtocol] = []
    private var loading: NSKeyValueObservation?
    private let page = PageCounter()
    private var account: String?
    /// Main thread only. Set while the system lets the app finish its work in the background.
    private var background: UIBackgroundTaskIdentifier = .invalid

    override func load() {
        let log: UnitLog = { Self.logger.info("\($0, privacy: .public)") }
        let http = URLSessionUnitHttp()
        registrar = UnitRegistrar(env: native, http: http, store: KeychainUnitStore(), log: log)
        tokens = CallerTokens(registrar: registrar, http: http, log: log)
        relay = UnitRelay(apiBase: native.apiBase, account: { [registrar] in
            (try? registrar!.account()).map { ($0.entryKey, $0.token) }
        }, ticket: { [tokens] force, existingOnly in
            try tokens!.get(force: force, existingOnly: existingOnly)
        }, log: log)
        account = try? registrar.account().entryKey
        DispatchQueue.main.async { [weak self] in self?.follow() }
    }

    deinit { observers.forEach(NotificationCenter.default.removeObserver) }

    /// Main thread.
    private func follow() {
        // The page is going away (reload, sign-in): nobody is left to hear about its requests.
        loading = webView?.observe(\.isLoading, options: .new) { [weak self] _, change in
            guard let self, change.newValue == true else { return }
            self.page.next()
            self.relay.cancelAll()
        }
        observe(UserDefaults.didChangeNotification) { $0.accountMayHaveChanged() }
        observe(UIApplication.didEnterBackgroundNotification) { $0.enterBackground() }
        observe(UIApplication.willEnterForegroundNotification) { $0.leaveBackground() }
    }

    private func observe(_ name: Notification.Name, _ body: @escaping (UnitPlugin) -> Void) {
        observers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
            if let self { body(self) }
        })
    }

    /// Signed out, or in as somebody else: stop what the last account was doing. Its entry stays, for when it comes back.
    private func accountMayHaveChanged() {
        let now = try? registrar.account().entryKey
        guard now != account else { return }
        account = now
        relay.interruptAll("the account changed")
        identityQueue.async { [tokens] in tokens?.invalidate() }
    }

    /// iOS stops the app soon after it leaves the screen, and its connections die without a word. It is given some time to
    /// finish; what is open after that is closed here, so that the page knows and tries again when it is back.
    private func enterBackground() {
        background = UIApplication.shared.beginBackgroundTask(withName: "forsion.unit.relay") { [weak self] in
            self?.relay.interruptAll("the app was suspended")
            self?.endBackground()
        }
        if background == .invalid { relay.interruptAll("the app was suspended") }
    }

    private func leaveBackground() {
        // No time was left at the end: anything open was started just before the app was stopped.
        if background == .invalid { relay.interruptAll("the app was suspended") }
        endBackground()
    }

    private func endBackground() {
        guard background != .invalid else { return }
        UIApplication.shared.endBackgroundTask(background)
        background = .invalid
    }

    // MARK: - Methods, all on Capacitor's plugin queue

    @objc func config(_ call: CAPPluginCall) {
        call.resolve(["apiBase": native.apiBase ?? NSNull()])
    }

    /// The page sends no request before this returns, so whatever is running now belongs to an earlier one.
    @objc func attach(_ call: CAPPluginCall) {
        relay.cancelAll()
        config(call)
    }

    @objc func status(_ call: CAPPluginCall) {
        let identity = registrar.current()
        call.resolve(["registered": identity != nil, "unitId": identity?.unitId ?? NSNull(), "name": identity?.name ?? NSNull()])
    }

    @objc func ensureRegistered(_ call: CAPPluginCall) {
        let account = Result { [registrar] in try registrar!.account() }
        identityQueue.async { [registrar] in
            do {
                let (identity, created) = try registrar!.ensure(account.get())
                call.resolve(["unitId": identity.unitId, "name": identity.name, "created": created])
            } catch {
                Self.reject(call, error)
            }
        }
    }

    @objc func forget(_ call: CAPPluginCall) {
        let remote = call.getBool("remote", false)
        guard let account = try? registrar.account() else { return call.resolve(["ok": true]) }
        identityQueue.async { [registrar, tokens] in
            tokens!.invalidate()
            do {
                try registrar!.forget(account, remote: remote)
                call.resolve(["ok": true])
            } catch {
                Self.reject(call, error)
            }
        }
    }

    @objc func request(_ call: CAPPluginCall) {
        let headers = (call.getObject("headers") ?? [:]).compactMapValues { $0 as? String }
        let request = UnitRelay.Request(
            id: call.getString("id", ""), unitId: call.getString("unitId", ""), path: call.getString("path", ""),
            method: call.getString("method", "GET").uppercased(), headers: headers, body: call.getString("body"),
            existingCallerOnly: call.getBool("existingCallerOnly", false)
        )
        relay.start(request, PageSink(call, id: request.id, page: page, relay: relay))
    }

    @objc func cancel(_ call: CAPPluginCall) {
        if let id = call.getString("id") { relay.cancel(id) }
        call.resolve(["ok": true])
    }

    private static func reject(_ call: CAPPluginCall, _ error: Error) {
        let error = error as? UnitError ?? UnitError(UnitError.network, "unexpected failure")
        call.reject(error.message, error.code)
    }
}

/// Goes up with every page load, so that an answer is not given to a page that did not ask.
private final class PageCounter {
    private let lock = NSLock()
    private var count = 0
    var current: Int { lock.withLock { count } }
    func next() { lock.withLock { count += 1 } }
}

/// Hands the events of one request to the page's callback. The page drops the callback at the last one (`keepAlive` false).
private final class PageSink: UnitRelay.Sink {
    private let call: CAPPluginCall
    private let id: String
    private let page: PageCounter
    private let born: Int
    private weak var relay: UnitRelay?
    private var done = false

    init(_ call: CAPPluginCall, id: String, page: PageCounter, relay: UnitRelay) {
        self.call = call
        self.id = id
        self.page = page
        self.relay = relay
        born = page.current
    }

    func head(status: Int, headers: [String: String]) { send(["type": "head", "status": status, "headers": headers]) }
    func chunk(_ data: Data) { send(["type": "chunk", "b64": data.base64EncodedString()]) }
    func end() { send(["type": "end"], last: true) }
    func error(_ code: String, _ message: String) { send(["type": "error", "code": code, "message": message], last: true) }

    /// After a cancel the page no longer listens; this only lets it drop the callback.
    func close() { error(UnitError.network, "cancelled") }

    private func send(_ event: PluginCallResultData, last: Bool = false) {
        guard !done else { return }
        guard born == page.current else {
            done = true
            relay?.cancel(id)
            return
        }
        done = last
        call.keepAlive = !last
        call.resolve(event)
    }
}
