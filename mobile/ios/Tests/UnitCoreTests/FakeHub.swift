import CryptoKit
import Foundation
@testable import UnitCore

/// The identity routes of the server (unit-hub routes/user.ts), answering from its own rows. It keeps hashes, as the server
/// does, so whether a secret is right is decided by comparing and not by the test.
final class FakeHub: UnitHttp {
    static let api = "https://api.forsion.net/api"

    struct Call {
        let method: String, path: String, headers: [String: String], body: Data?
        var json: [String: Any] { body.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:] }
    }

    struct Row {
        let user: String, kind: String
        var secretHash: String
        var callerHash: String?
    }

    var calls: [Call] = []
    var rows: [String: Row] = [:]
    var now = Date(timeIntervalSince1970: 1_790_000_000)
    var sendsDate = true
    /// A server without the caller-token route: an HTML 404.
    var isOld = false
    /// The next caller-secret answers this.
    var failCallerSecret: Int?
    /// Every caller-token / register answers this.
    var mintStatus: Int?
    var registerStatus: Int?
    /// No answer at all, for paths that match `downPath` (nil = all).
    var down: Error?
    var downPath: String?
    var rejectsToken = false
    /// Called inside `register`, to hold it there.
    var onRegister: (() -> Void)?
    private var minted = 0

    func count(_ method: String, _ pattern: String) -> Int {
        calls.filter { $0.method == method && Self.matches($0.path, pattern) }.count
    }

    var registrations: Int { count("POST", "/units/register") }
    var mints: Int { count("POST", "/units/(?!\(UnitRegistrar.probeUnitId))[^/]+/caller-token") }

    static func sha(_ text: String) -> String {
        SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    private static func matches(_ path: String, _ pattern: String) -> Bool {
        path.range(of: "^(\(pattern))$", options: .regularExpression) != nil
    }

    func send(_ method: String, _ url: String, headers: [String: String], body: Data?) throws -> UnitResponse {
        precondition(url.hasPrefix(Self.api), "sent outside apiBase: \(url)")
        let path = String(url.dropFirst(Self.api.count))
        let call = Call(method: method, path: path, headers: headers, body: body)
        calls.append(call)
        if let down, downPath.map({ Self.matches(path, $0) }) ?? true { throw down }
        let token = headers["Authorization"].map { String($0.dropFirst("Bearer ".count)) }
        guard !rejectsToken, let user = UnitIdentity.userId(fromJwt: token) else { return answer(401, ["detail": "Invalid or expired token"]) }
        if method == "POST", path == "/units/register" {
            onRegister?()
            if let registerStatus { return answer(registerStatus, ["detail": "boom"]) }
            let id = UUID().uuidString.lowercased(), secret = UUID().uuidString
            rows[id] = Row(user: user, kind: call.json["kind"] as? String ?? "desktop", secretHash: Self.sha(secret))
            return answer(200, ["unitId": id, "secret": secret])
        }
        let parts = path.split(separator: "/").map(String.init)
        let id = parts.count > 1 ? parts[1] : ""
        if method == "POST", parts.last == "caller-token", isOld {
            return UnitResponse(status: 404, body: Data("<!DOCTYPE html><pre>Cannot POST</pre>".utf8), date: nil)
        }
        guard var row = rows[id], row.user == user else { return refusal(404, "UNIT_NOT_FOUND") }
        if method == "DELETE" {
            rows[id] = nil
            return answer(200, ["ok": true])
        }
        if parts.last == "caller-secret" {
            guard headers["X-Unit-Secret"].map(Self.sha) == row.secretHash else { return refusal(403, "UNIT_SECRET_MISMATCH") }
            if let status = failCallerSecret {
                failCallerSecret = nil
                return answer(status, ["detail": "boom"])
            }
            let secret = UUID().uuidString
            row.callerHash = Self.sha(secret)
            rows[id] = row
            return answer(200, ["unitId": id, "callerSecret": secret])
        }
        guard let given = headers["X-Unit-Caller-Secret"], Self.sha(given) == row.callerHash else {
            return refusal(403, "UNIT_CALLER_SECRET_MISMATCH")
        }
        if let mintStatus { return answer(mintStatus, ["detail": "boom"]) }
        minted += 1
        return answer(200, ["unitId": id, "token": "fuc1.t\(minted)", "expiresAt": Int(now.timeIntervalSince1970) + 600])
    }

    private func answer(_ status: Int, _ body: [String: Any]) -> UnitResponse {
        UnitResponse(status: status, body: try! JSONSerialization.data(withJSONObject: body), date: sendsDate ? now : nil)
    }

    private func refusal(_ status: Int, _ code: String) -> UnitResponse { answer(status, ["detail": "x", "code": code]) }
}

final class MemoryStore: UnitStore {
    var entries: [String: String] = [:]
    var readFailure: Error?
    var writeFailure: Error?
    var removeFailure: Error?

    func get(_ key: String) throws -> String? {
        if let readFailure { throw readFailure }
        return entries[key]
    }

    func put(_ key: String, _ value: String) throws {
        if let writeFailure { throw writeFailure }
        entries[key] = value
    }

    func remove(_ key: String) throws {
        if let removeFailure { throw removeFailure }
        entries[key] = nil
    }
}

final class TestEnvironment: UnitEnvironment {
    var apiBase: String? = FakeHub.api
    var token: String? = jwt(#"{"userId":"u1"}"#)
    var deviceName = "Test phone"
}

final class TestClock {
    var elapsed: TimeInterval = 1000
    var wall = Date(timeIntervalSince1970: 1_790_000_000)
    var clock: UnitClock { UnitClock(elapsed: { self.elapsed }, now: { self.wall }) }

    func advance(_ seconds: TimeInterval) {
        elapsed += seconds
        wall += seconds
    }
}

func jwt(_ payload: String) -> String {
    func part(_ text: String) -> String {
        Data(text.utf8).base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
    return "\(part(#"{"alg":"HS256"}"#)).\(part(payload)).sig"
}

/// The code of the UnitError thrown, nil if none was.
func code(_ body: () throws -> Any) -> String? {
    do { _ = try body() } catch { return (error as? UnitError)?.code ?? "\(error)" }
    return nil
}
