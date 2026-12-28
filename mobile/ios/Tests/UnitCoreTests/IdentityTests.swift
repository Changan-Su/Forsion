import Security
import XCTest
@testable import UnitCore

final class RelayPathsTests: XCTestCase {
    /// The table shared with Android and the page.
    func testSharedTable() throws {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../android/app/src/test/resources/relay-paths.json")
        let table = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as! [String: Any]
        let cases = (table["cases"] as! [[String: Any]]).filter { $0["native"] is Bool }
        XCTAssertGreaterThanOrEqual(cases.count, 30)
        for item in cases {
            XCTAssertEqual(RelayPaths.check(unitId: item["id"] as? String, path: item["path"] as? String), item["native"] as? Bool,
                           item["name"] as? String ?? "")
        }
    }

    func testBytesAndLengths() {
        XCTAssertFalse(RelayPaths.checkPath("/engine/a\n"))
        XCTAssertFalse(RelayPaths.checkPath("/engine/e\u{301}"))
        XCTAssertFalse(RelayPaths.checkPath("/engine/%2"))
        XCTAssertFalse(RelayPaths.checkPath("/engine/%2E%2e/unit/mcp"))
        XCTAssertFalse(RelayPaths.checkPath(nil))
        XCTAssertTrue(RelayPaths.checkPath("/engine/" + String(repeating: "a", count: RelayPaths.maxPath - 8)))
        XCTAssertFalse(RelayPaths.checkPath("/engine/" + String(repeating: "a", count: RelayPaths.maxPath - 7)))
        XCTAssertFalse(RelayPaths.isUnitId("0f8fad5b-d9cb-469f-a165-70867728950e\n"))
        XCTAssertFalse(RelayPaths.isUnitId("0F8FAD5B-D9CB-469F-A165-70867728950E"))
    }

    func testApiBase() {
        XCTAssertEqual(RelayPaths.checkApiBase(" https://api.forsion.net/api/ "), "https://api.forsion.net/api")
        XCTAssertEqual(RelayPaths.checkApiBase("http://localhost:8813/api"), "http://localhost:8813/api")
        for bad in [nil, "", "http://evil.test/api", "http://localhost.evil.test/api", "http://localhost@evil.test/api",
                    "https://user@evil.test/api", "https://a.test/api?x=1", "https://a.test/api#x", "ftp://a.test", "https://"] {
            XCTAssertNil(RelayPaths.checkApiBase(bad), bad ?? "nil")
        }
    }
}

final class IdentityTests: XCTestCase {
    func testUserIdFromJwt() {
        XCTAssertEqual(UnitIdentity.userId(fromJwt: jwt(#"{"userId":"u_42","username":"x"}"#)), "u_42")
        XCTAssertEqual(UnitIdentity.userId(fromJwt: jwt(#"{"userId":7}"#)), "7")
        for bad in [nil, "plain-token", "a.@@@.c", jwt(#"{"sub":"u"}"#), jwt(#"{"userId":"  "}"#), jwt(#"{"userId":null}"#)] {
            XCTAssertNil(UnitIdentity.userId(fromJwt: bad), bad ?? "nil")
        }
    }

    func testEntryKeySeparatesAccountsAndServers() {
        let key = UnitIdentity.entryKey(apiBase: "https://api.forsion.net/api", userId: "u1")
        XCTAssertNotNil(key.range(of: "^acct\\.[0-9a-f]{64}$", options: .regularExpression))
        XCTAssertNotEqual(key, UnitIdentity.entryKey(apiBase: "https://api.forsion.net/api", userId: "u2"))
        XCTAssertNotEqual(key, UnitIdentity.entryKey(apiBase: "https://self.host/api", userId: "u1"))
    }

    func testJsonRoundTripAndRejects() throws {
        let id = "0f8fad5b-d9cb-469f-a165-70867728950e"
        let identity = UnitIdentity(unitId: id, deviceSecret: "dev", callerSecret: "caller", name: "Phone", createdAt: 5)
        XCTAssertEqual(UnitIdentity(json: try identity.json), identity)
        for bad in [
            #"{"v":2,"unitId":"\#(id)","deviceSecret":"d","callerSecret":"c","name":"","createdAt":1}"#,
            #"{"v":1,"unitId":"NOT-A-UUID","deviceSecret":"d","callerSecret":"c","name":"","createdAt":1}"#,
            #"{"v":1,"unitId":"\#(id)","deviceSecret":"","callerSecret":"c","name":"","createdAt":1}"#,
            "garbage",
        ] { XCTAssertNil(UnitIdentity(json: bad), bad) }
    }
}

/// A keychain that remembers what it was asked. The real one is read back by scripts/unit-relay-ios.cjs.
final class KeychainTests: XCTestCase {
    private var items: [String: [CFString: Any]] = [:]
    private var queries: [[CFString: Any]] = []
    private var status: OSStatus = errSecSuccess
    private lazy var store: KeychainUnitStore = {
        func read(_ query: CFDictionary) -> [CFString: Any] {
            let query = query as! [CFString: Any]
            queries.append(query)
            return query
        }
        func key(_ query: [CFString: Any]) -> String { query[kSecAttrAccount] as! String }
        return KeychainUnitStore(calls: .init(
            copy: { [self] query, found in
                let query = read(query)
                if status != errSecSuccess { return status }
                guard let item = items[key(query)] else { return errSecItemNotFound }
                found?.pointee = item[kSecValueData] as CFTypeRef
                return errSecSuccess
            },
            add: { [self] query, _ in
                let query = read(query)
                if status != errSecSuccess { return status }
                items[key(query)] = query
                return errSecSuccess
            },
            update: { [self] query, change in
                let query = read(query)
                if status != errSecSuccess { return status }
                guard let item = items[key(query)] else { return errSecItemNotFound }
                items[key(query)] = item.merging(change as! [CFString: Any]) { $1 }
                return errSecSuccess
            },
            delete: { [self] query in
                let query = read(query)
                if status != errSecSuccess { return status }
                return items.removeValue(forKey: key(query)) == nil ? errSecItemNotFound : errSecSuccess
            }
        ))
    }()

    func testStaysOnThisPhoneAndNeedsItUnlocked() throws {
        try store.put("acct.a", "one")
        try store.put("acct.a", "two")
        XCTAssertEqual(try store.get("acct.a"), "two")
        let item = try XCTUnwrap(items["acct.a"])
        XCTAssertEqual(item[kSecAttrAccessible] as? String, kSecAttrAccessibleWhenUnlockedThisDeviceOnly as String)
        XCTAssertEqual(item[kSecAttrSynchronizable] as? Bool, false)
        XCTAssertEqual(item[kSecClass] as? String, kSecClassGenericPassword as String)
        XCTAssertEqual(item[kSecAttrService] as? String, KeychainUnitStore.service)
        XCTAssertNil(item[kSecAttrAccessGroup], "not shared with another app or an extension")
        for query in queries {
            XCTAssertEqual(query[kSecAttrSynchronizable] as? Bool, false)
            XCTAssertEqual(query[kSecUseDataProtectionKeychain] as? Bool, true)
            XCTAssertEqual(query[kSecAttrAccount] as? String, "acct.a")
        }
        try store.remove("acct.a")
        XCTAssertNil(try store.get("acct.a"))
        XCTAssertNoThrow(try store.remove("acct.a"))
    }

    func testFailuresAreNotAnEmptyKeychain() {
        status = errSecInteractionNotAllowed
        XCTAssertThrowsError(try store.get("acct.a")) { XCTAssertTrue(($0 as? KeychainError)?.isLocked == true) }
        status = errSecMissingEntitlement
        XCTAssertThrowsError(try store.get("acct.a")) { XCTAssertTrue(($0 as? KeychainError)?.isLocked == false) }
        XCTAssertThrowsError(try store.put("acct.a", "x"))
        XCTAssertThrowsError(try store.remove("acct.a"))
    }
}
