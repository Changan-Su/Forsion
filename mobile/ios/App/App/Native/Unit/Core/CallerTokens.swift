import Foundation

/// The ticket that tells a computer which phone is calling (`X-Forsion-Caller`), kept in memory only. Counterpart of
/// Android's CallerTokens.java.
///
/// POST /units/{this phone}/caller-token with X-Unit-Caller-Secret → {token, expiresAt}, good for ten minutes and for any
/// computer of the account. It is replaced a minute early, and never used for another account.
/// Repairs, once per call: 403 UNIT_CALLER_SECRET_MISMATCH → new caller secret; 404 UNIT_NOT_FOUND → register again.
/// Every error thrown here already has a relay code (UnitError.relayCode).
final class CallerTokens {
    static let margin: TimeInterval = 60
    /// Whatever the server says, a ticket is not kept longer.
    static let maxLife: TimeInterval = 600

    private let registrar: UnitRegistrar
    private let http: UnitHttp
    private let clock: UnitClock
    private let log: UnitLog

    private let lock = NSRecursiveLock()
    private var cached: (owner: String, token: String, refreshAt: TimeInterval)?

    init(registrar: UnitRegistrar, http: UnitHttp, clock: UnitClock = UnitClock(), log: @escaping UnitLog) {
        self.registrar = registrar
        self.http = http
        self.clock = clock
        self.log = log
    }

    /// `force` gets a new one even if the last still looks good. `existingOnly` neither registers nor repairs: for checks
    /// the user did not ask for.
    func get(force: Bool = false, existingOnly: Bool = false) throws -> String {
        try lock.withLock {
            do {
                let account = try registrar.account()
                let identity = try existingOnly ? registrar.existing(account) : registrar.ensureLazy(account)
                guard let identity else { throw UnitError(UnitError.callerUnavailable, "no registered caller") }
                if !force, let cached, cached.owner == owner(account, identity), clock.elapsed() < cached.refreshAt {
                    return cached.token
                }
                cached = nil
                return try mint(account, identity, repair: !existingOnly)
            } catch let error as UnitError {
                throw error.forRelay
            }
        }
    }

    func invalidate() {
        lock.withLock { cached = nil }
    }

    private func owner(_ account: UnitRegistrar.Account, _ identity: UnitIdentity) -> String {
        "\(account.entryKey)|\(identity.unitId)"
    }

    private func mint(_ account: UnitRegistrar.Account, _ identity: UnitIdentity, repair: Bool) throws -> String {
        var headers = account.headers
        headers["X-Unit-Caller-Secret"] = identity.callerSecret
        let sent = clock.elapsed()
        let answer: UnitResponse
        do {
            answer = try http.send("POST", account.url("\(identity.unitId)/caller-token"), headers: headers, body: nil)
        } catch {
            log("[unit] caller-token: \(kind(of: error))")
            throw UnitError(UnitError.network, "caller-token: network error")
        }
        if answer.status == 200 {
            let token = answer.string("token")
            guard !token.isEmpty, let expires = (answer.json?["expiresAt"] as? NSNumber)?.doubleValue, expires > 0 else {
                throw UnitError(UnitError.callerUnavailable, "caller-token: bad response")
            }
            let life = min(Self.maxLife, max(0, expires - (answer.date ?? clock.now()).timeIntervalSince1970))
            // Counted from when the request went out: the time the answer took is lost.
            cached = (owner(account, identity), token, sent + life - Self.margin)
            return token
        }
        log("[unit] caller-token → \(answer.status) \(answer.code ?? "")")
        switch (answer.status, answer.code) {
        case (403, "UNIT_CALLER_SECRET_MISMATCH") where repair:
            return try mint(account, registrar.rotateCallerSecret(account, identity), repair: false)
        case (404, "UNIT_NOT_FOUND") where repair:
            return try mint(account, registrar.reRegister(account, identity, deleteStale: false), repair: false)
        case (404, nil):
            throw UnitError(UnitError.callerUnsupported, "caller-token route missing")
        default:
            throw UnitError.server("caller-token", answer.status)
        }
    }
}
