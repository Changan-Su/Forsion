import CryptoKit
import Foundation

/// This phone as a Unit (kind `phone`). The two secrets stay in native code: they are kept in the keychain and never cross
/// the Capacitor bridge or reach a log. The name is for display only; computers trust the id.
struct UnitIdentity: Codable, Equatable {
    var v = 1
    let unitId: String
    /// Proves to the server that this is the registered phone; only used to get a new `callerSecret`.
    let deviceSecret: String
    /// Exchanged for the short-lived tickets that go with each relayed request.
    var callerSecret: String
    let name: String
    let createdAt: Int64

    var json: String {
        get throws { String(decoding: try JSONEncoder().encode(self), as: UTF8.self) }
    }

    /// nil for anything that is not a complete entry of this version.
    init?(json: String) {
        guard let value = try? JSONDecoder().decode(UnitIdentity.self, from: Data(json.utf8)), value.v == 1,
              RelayPaths.isUnitId(value.unitId), !value.deviceSecret.isEmpty, !value.callerSecret.isEmpty else { return nil }
        self = value
    }

    init(unitId: String, deviceSecret: String, callerSecret: String, name: String, createdAt: Int64) {
        self.unitId = unitId
        self.deviceSecret = deviceSecret
        self.callerSecret = callerSecret
        self.name = name
        self.createdAt = createdAt
    }

    /// One entry per server and account, so that one account's secrets are never used for another.
    static func entryKey(apiBase: String, userId: String) -> String {
        "acct." + SHA256.hash(data: Data("\(apiBase)|\(userId)".utf8)).map { String(format: "%02x", $0) }.joined()
    }

    /// `userId` from the payload of the sign-in token. The signature is not checked: this only picks the entry, and the
    /// server refuses a wrong one.
    static func userId(fromJwt token: String?) -> String? {
        guard let parts = token?.split(separator: ".", omittingEmptySubsequences: false), parts.count == 3,
              !parts[1].isEmpty, !parts[2].isEmpty else { return nil }
        var payload = parts[1].replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        while payload.count % 4 != 0 { payload += "=" }
        guard let data = Data(base64Encoded: payload),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        let id = (object["userId"] as? String ?? (object["userId"] as? NSNumber)?.stringValue)?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return id?.isEmpty == false ? id : nil
    }
}
