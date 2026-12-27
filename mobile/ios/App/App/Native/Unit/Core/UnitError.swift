import Foundation

/// A failure of the identity or the relay. The codes are Android's (UnitError.java) and part of the page's contract:
/// `not_signed_in` · `no_api_base` · `network` · `server_<status>` · `storage` from ensureRegistered, and
/// `caller_unsupported` · `caller_unavailable` · `auth_expired` from the relay.
/// The message names the step and the status only, never a token, a secret or a response body: it reaches the page and the log.
struct UnitError: Error, Equatable {
    static let network = "network"
    static let authExpired = "auth_expired"
    static let callerUnavailable = "caller_unavailable"
    static let callerUnsupported = "caller_unsupported"
    static let storage = "storage"

    let code: String
    let message: String

    init(_ code: String, _ message: String) {
        self.code = code
        self.message = message
    }

    static func server(_ phase: String, _ status: Int) -> UnitError {
        UnitError("server_\(status)", "\(phase) → \(status)")
    }

    /// Goes away by itself: no network, a gateway's 5xx, a rate limit.
    private var isTransient: Bool {
        code == Self.network || code == "server_429" || (code.hasPrefix("server_5") && code.count == 10)
    }

    /// What the page is told about a relayed request. A transient failure must stay `network`: the page waits and tries
    /// again, while `caller_unavailable` is final for that computer.
    var relayCode: String {
        if isTransient { return Self.network }
        if code == Self.authExpired || code == "server_401" { return Self.authExpired }
        return code == Self.callerUnsupported ? code : Self.callerUnavailable
    }

    var forRelay: UnitError { UnitError(relayCode, message) }
}
