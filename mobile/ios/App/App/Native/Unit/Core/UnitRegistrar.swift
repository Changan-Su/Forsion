import Foundation

protocol UnitEnvironment {
    /// The address built into the app (NativeConfig).
    var apiBase: String? { get }
    /// The sign-in token, read each time: after signing out, whatever is still running fails.
    var token: String? { get }
    /// For display only.
    var deviceName: String { get }
}

struct UnitClock {
    /// Seconds that keep counting while the phone sleeps (ProcessInfo.systemUptime does not).
    var elapsed: () -> TimeInterval = { TimeInterval(clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW)) / 1e9 }
    var now: () -> Date = { Date() }
}

typealias UnitLog = (String) -> Void

/// Registers this phone as a Unit and looks after its two secrets. Counterpart of Android's UnitRegistrar.java; the
/// server side is unit-hub's routes/user.ts.
///
/// Registering, done the first time a computer is chosen and not at sign-in:
///   0. POST /units/00000000-…/caller-token → 404 UNIT_NOT_FOUND from a server that knows callers. A 404 without a code
///      comes from an older one: `caller_unsupported`, and no row is made.
///   1. POST /units/register {name, platform: "ios", kind: "phone"} → {unitId, secret}
///   2. POST /units/{id}/caller-secret with X-Unit-Secret → {callerSecret}. If this fails the row is deleted again.
///   3. The entry goes into the keychain.
///
/// After `forget`, registering on demand and repairs are refused until `ensure` is called by choosing a computer: a
/// request still running when the phone was removed must not register it again.
///
/// Calls block on the network. `lock` is held meanwhile, so `current` takes only `storeLock`.
final class UnitRegistrar {
    struct Account {
        let apiBase: String
        let token: String
        let entryKey: String

        var headers: [String: String] { ["Authorization": "Bearer \(token)", "Accept": "application/json"] }

        func url(_ path: String) -> String { "\(apiBase)/units/\(path)" }
    }

    static let reRegisterInterval: TimeInterval = 10 * 60
    static let maxName = 120
    /// Nobody's unit: a server that has the route answers 404 UNIT_NOT_FOUND.
    static let probeUnitId = "00000000-0000-0000-0000-000000000000"

    private let env: UnitEnvironment
    private let http: UnitHttp
    private let store: UnitStore
    private let clock: UnitClock
    private let log: UnitLog

    private let lock = NSRecursiveLock()
    private var lastReRegister: TimeInterval?
    private var forgottenKey: String?
    /// Only around reading and writing entries, never across a request.
    private let storeLock = NSLock()

    init(env: UnitEnvironment, http: UnitHttp, store: UnitStore, clock: UnitClock = UnitClock(), log: @escaping UnitLog) {
        self.env = env
        self.http = http
        self.store = store
        self.clock = clock
        self.log = log
    }

    /// Who is signed in now. No network, no lock.
    func account() throws -> Account {
        guard let apiBase = RelayPaths.checkApiBase(env.apiBase) else { throw UnitError("no_api_base", "no usable apiBase") }
        guard let token = env.token, let userId = UnitIdentity.userId(fromJwt: token) else {
            throw UnitError("not_signed_in", "not signed in")
        }
        return Account(apiBase: apiBase, token: token, entryKey: UnitIdentity.entryKey(apiBase: apiBase, userId: userId))
    }

    /// The entry of the signed-in account, without waiting for a registration in progress.
    func current() -> UnitIdentity? {
        (try? account()).flatMap { try? existing($0) }
    }

    /// nil = this account has no entry. Throws when the keychain cannot tell: taking that for "not registered" would
    /// register the phone a second time and lose the trust computers have in the first id.
    func existing(_ account: Account) throws -> UnitIdentity? {
        try storeLock.withLock {
            let json: String?
            do {
                json = try store.get(account.entryKey)
            } catch {
                log("[unit] cannot read the identity (\(kind(of: error)))")
                let locked = (error as? KeychainError)?.isLocked == true
                throw UnitError(locked ? UnitError.network : UnitError.storage, "identity: cannot read the keychain")
            }
            guard let json else { return nil }
            if let identity = UnitIdentity(json: json) { return identity }
            log("[unit] identity entry malformed; dropping it")
            try? store.remove(account.entryKey)
            return nil
        }
    }

    /// Registers if needed, because the user chose a computer. Also lifts the block set by `forget`.
    /// `asked`: who was signed in when the page called. Throws if somebody else is by now, since the wait may be long.
    func ensure(_ asked: Account? = nil) throws -> (identity: UnitIdentity, created: Bool) {
        try lock.withLock {
            let account = try account()
            if let asked, asked.entryKey != account.entryKey { throw UnitError("not_signed_in", "the account changed") }
            if forgottenKey == account.entryKey { forgottenKey = nil }
            if let identity = try existing(account) { return (identity, false) }
            return (try register(account), true)
        }
    }

    /// Registers if needed, because a request wants a ticket.
    func ensureLazy(_ account: Account) throws -> UnitIdentity {
        try lock.withLock {
            try refuseIfForgotten(account)
            return try existing(account) ?? register(account)
        }
    }

    /// Deletes the entry and, with `remote`, the row on the server (a failure there is only logged). Throws when the
    /// keychain cannot be read or changed; both are then left alone, so that trying again can remove them.
    /// `asked`: who was signed in when the page called, whoever is now.
    func forget(_ asked: Account? = nil, remote: Bool) throws {
        try lock.withLock {
            guard let account = try asked ?? (try? account()) else { return }
            forgottenKey = account.entryKey
            let identity = try existing(account)
            do {
                try storeLock.withLock { try store.remove(account.entryKey) }
            } catch {
                log("[unit] cannot delete the identity (\(kind(of: error)))")
                throw UnitError(UnitError.storage, "forget: cannot delete from the keychain")
            }
            if remote, let identity { deleteRow(account, identity.unitId) }
        }
    }

    /// The server refused the caller secret: get a new one with the device secret, which keeps the unit id.
    func rotateCallerSecret(_ account: Account, _ identity: UnitIdentity) throws -> UnitIdentity {
        try lock.withLock {
            try refuseIfForgotten(account)
            let answer = try callerSecret(account, identity.unitId, identity.deviceSecret, phase: "rotate")
            if answer.status == 200 {
                let secret = answer.string("callerSecret")
                guard !secret.isEmpty else { throw UnitError(UnitError.callerUnavailable, "rotate: bad response") }
                var rotated = identity
                rotated.callerSecret = secret
                try persist(account, rotated)
                return rotated
            }
            switch (answer.status, answer.code) {
            case (403, "UNIT_SECRET_MISMATCH"): return try reRegister(account, identity, deleteStale: true)
            case (404, "UNIT_NOT_FOUND"): return try reRegister(account, identity, deleteStale: false)
            default: throw UnitError.server("rotate", answer.status)
            }
        }
    }

    /// Registers again, at most once in ten minutes so that a fault cannot fill the list of devices.
    /// `deleteStale`: the old row is still there but useless, so take it off the list.
    func reRegister(_ account: Account, _ stale: UnitIdentity, deleteStale: Bool) throws -> UnitIdentity {
        try lock.withLock {
            try refuseIfForgotten(account)
            let now = clock.elapsed()
            if let last = lastReRegister, now - last < Self.reRegisterInterval {
                throw UnitError(UnitError.callerUnavailable, "re-registration throttled")
            }
            lastReRegister = now
            log("[unit] re-registering this phone")
            storeLock.withLock { try? store.remove(account.entryKey) }
            if deleteStale { deleteRow(account, stale.unitId) }
            return try register(account)
        }
    }

    // MARK: -

    private func refuseIfForgotten(_ account: Account) throws {
        guard forgottenKey == account.entryKey else { return }
        throw UnitError(UnitError.callerUnavailable, "this phone was removed; register it again from the devices sheet")
    }

    private func probeCallerSupport(_ account: Account) throws {
        let answer = try call("POST", account.url("\(Self.probeUnitId)/caller-token"), account.headers, phase: "probe")
        switch (answer.status, answer.code) {
        case (404, "UNIT_NOT_FOUND"): return
        case (404, nil): throw UnitError(UnitError.callerUnsupported, "server has no caller-token route")
        default: throw UnitError.server("probe", answer.status)
        }
    }

    private func register(_ account: Account) throws -> UnitIdentity {
        try probeCallerSupport(account)
        let trimmed = env.deviceName.trimmingCharacters(in: .whitespacesAndNewlines)
        let name = trimmed.isEmpty ? "iPhone" : String(trimmed.prefix(Self.maxName))
        var headers = account.headers
        headers["Content-Type"] = "application/json; charset=utf-8"
        let body = try JSONEncoder().encode(["name": name, "platform": "ios", "kind": "phone"])
        let row = try call("POST", account.url("register"), headers, body, phase: "register")
        let unitId = row.string("unitId").lowercased(), secret = row.string("secret")
        guard row.status == 200, RelayPaths.isUnitId(unitId), !secret.isEmpty else { throw UnitError.server("register", row.status) }

        do {
            let answer = try callerSecret(account, unitId, secret, phase: "caller-secret")
            let callerSecret = answer.status == 200 ? answer.string("callerSecret") : ""
            guard !callerSecret.isEmpty else {
                if answer.status == 404, answer.code == nil {
                    throw UnitError(UnitError.callerUnsupported, "caller-secret route missing")
                }
                throw UnitError.server("caller-secret", answer.status)
            }
            let identity = UnitIdentity(unitId: unitId, deviceSecret: secret, callerSecret: callerSecret, name: name,
                                        createdAt: Int64(clock.now().timeIntervalSince1970 * 1000))
            try persist(account, identity)
            return identity
        } catch {
            // Without its secrets the row can never be used.
            deleteRow(account, unitId)
            throw error
        }
    }

    private func callerSecret(_ account: Account, _ unitId: String, _ deviceSecret: String, phase: String) throws -> UnitResponse {
        var headers = account.headers
        headers["X-Unit-Secret"] = deviceSecret
        return try call("POST", account.url("\(unitId)/caller-secret"), headers, phase: phase)
    }

    private func persist(_ account: Account, _ identity: UnitIdentity) throws {
        do {
            try storeLock.withLock { try store.put(account.entryKey, identity.json) }
        } catch {
            log("[unit] cannot store the identity (\(kind(of: error)))")
            throw UnitError(UnitError.storage, "cannot store the identity")
        }
    }

    private func deleteRow(_ account: Account, _ unitId: String) {
        do {
            let answer = try http.send("DELETE", account.url(unitId), headers: account.headers, body: nil)
            if answer.status != 200, answer.status != 404 { log("[unit] delete row → \(answer.status)") }
        } catch {
            log("[unit] delete row failed: \(kind(of: error))")
        }
    }

    private func call(_ method: String, _ url: String, _ headers: [String: String], _ body: Data? = nil,
                      phase: String) throws -> UnitResponse {
        do {
            return try http.send(method, url, headers: headers, body: body)
        } catch {
            log("[unit] \(phase): \(kind(of: error))")
            throw UnitError(UnitError.network, "\(phase): network error")
        }
    }
}
