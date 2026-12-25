import Foundation
import Security

/// Where the identity entries are kept.
protocol UnitStore {
    /// nil = there is no such entry. Throws when that cannot be told.
    func get(_ key: String) throws -> String?
    func put(_ key: String, _ value: String) throws
    func remove(_ key: String) throws
}

struct KeychainError: Error {
    let status: OSStatus

    /// The phone is locked. Says nothing about the entry; it can be read after unlocking.
    var isLocked: Bool { status == errSecInteractionNotAllowed }
}

/// The keychain, readable only while this phone is unlocked and only on this phone: not synced to iCloud, and not
/// readable from a backup restored to another phone.
/// iOS keeps keychain items when an app is deleted, so installing the app again finds the same identity.
struct KeychainUnitStore: UnitStore {
    static let service = "com.forsion.tangu.unit"

    /// The four system calls, replaceable so the attributes can be tested where a test may not use the keychain.
    struct Calls {
        var copy: (CFDictionary, UnsafeMutablePointer<CFTypeRef?>?) -> OSStatus = SecItemCopyMatching
        var add: (CFDictionary, UnsafeMutablePointer<CFTypeRef?>?) -> OSStatus = SecItemAdd
        var update: (CFDictionary, CFDictionary) -> OSStatus = SecItemUpdate
        var delete: (CFDictionary) -> OSStatus = SecItemDelete
    }

    var calls = Calls()

    func get(_ key: String) throws -> String? {
        var query = item(key)
        query[kSecReturnData] = true
        query[kSecMatchLimit] = kSecMatchLimitOne
        var found: CFTypeRef?
        let status = calls.copy(query as CFDictionary, &found)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = found as? Data else { throw KeychainError(status: status) }
        return String(decoding: data, as: UTF8.self)
    }

    func put(_ key: String, _ value: String) throws {
        let content: [CFString: Any] = [
            kSecValueData: Data(value.utf8),
            kSecAttrAccessible: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
        ]
        var status = calls.update(item(key) as CFDictionary, content as CFDictionary)
        if status == errSecItemNotFound {
            status = calls.add(item(key).merging(content) { $1 } as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw KeychainError(status: status) }
    }

    func remove(_ key: String) throws {
        let status = calls.delete(item(key) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw KeychainError(status: status) }
    }

    private func item(_ key: String) -> [CFString: Any] {
        [
            kSecClass: kSecClassGenericPassword,
            kSecAttrService: Self.service,
            kSecAttrAccount: key,
            kSecAttrSynchronizable: false,
            kSecUseDataProtectionKeychain: true,
        ]
    }
}
