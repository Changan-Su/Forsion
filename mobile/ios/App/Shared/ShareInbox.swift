import Foundation

/// What the share extension leaves for the app, in the container the two have in common (an App Group). Compiled into
/// both: ShareExtension/ writes, ShareInboxPlugin reads.
///
///     ShareInbox/<time>-<uuid>/share.json    the share, written last
///     ShareInbox/<time>-<uuid>/0, 1, …       its documents
///
/// A share is put together under a name starting with a dot and renamed when it is complete, so the app never sees half
/// of one. Documents are stored under a number: their real name comes from another app and is only ever data. The number
/// has no extension, which also keeps Capacitor's file server from answering with a response `fetch` cannot read (it does
/// so for the extensions of sound and film).
enum ShareInbox {
    static let group = "group.com.forsion.tangu"

    // The same caps as Android's FilePickPlan.kt and SharedContent, and mobile/src/pickedFiles.ts (which checks the bytes
    // it gets again). mobile/scripts/share-inbox.test.cjs compares them.
    static let maxFiles = 20
    static let maxFileBytes = 25 * 1024 * 1024
    static let maxTotalBytes = 60 * 1024 * 1024
    static let maxText = 100_000
    static let maxReported = 200

    struct Document: Codable {
        let file: String
        let name: String
        let type: String
        let size: Int
    }

    struct Share: Codable {
        var subject = ""
        var text = ""
        var documents: [Document] = []
        /// Names of documents that were left out: too large, too many, unreadable.
        var skipped: [String] = []

        var isEmpty: Bool { text.isEmpty && documents.isEmpty }
    }

    static func folder() -> URL? {
        guard let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) else { return nil }
        let folder = container.appendingPathComponent("ShareInbox", isDirectory: true)
        do { try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true) } catch { return nil }
        return folder
    }

    /// Trimmed, at most `maxText` UTF-16 units (what Kotlin and JavaScript count), never ending on half a character pair.
    static func clip(_ text: String) -> String {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.utf16.count > maxText else { return trimmed }
        let whole = trimmed as NSString
        let half = UTF16.isLeadSurrogate(whole.character(at: maxText - 1))
        return whole.substring(to: half ? maxText - 1 : maxText)
    }

    /// One share being put together by the extension.
    final class Draft {
        private let inbox: URL
        private let name: String
        private let staging: URL

        init() throws {
            guard let inbox = ShareInbox.folder() else { throw CocoaError(.fileNoSuchFile) }
            self.inbox = inbox
            name = String(format: "%013lld-%@", Int64(Date().timeIntervalSince1970 * 1000), UUID().uuidString)
            staging = inbox.appendingPathComponent("." + name, isDirectory: true)
            try FileManager.default.createDirectory(at: staging, withIntermediateDirectories: false)
        }

        func place(_ file: String) -> URL { staging.appendingPathComponent(file, isDirectory: false) }

        func commit(_ share: Share) throws {
            try JSONEncoder().encode(share).write(to: place("share.json"))
            try FileManager.default.moveItem(at: staging, to: inbox.appendingPathComponent(name, isDirectory: true))
        }

        func discard() { try? FileManager.default.removeItem(at: staging) }
    }

    /// Complete shares, oldest first.
    static func waiting() -> [String] {
        guard let folder = folder(), let names = try? FileManager.default.contentsOfDirectory(atPath: folder.path) else { return [] }
        return names.filter { !$0.hasPrefix(".") }.sorted()
    }

    /// nil = cannot be read now. The share stays where it is.
    static func read(_ id: String) -> (share: Share, folder: URL)? {
        guard let at = folder()?.appendingPathComponent(id, isDirectory: true),
              let data = try? Data(contentsOf: at.appendingPathComponent("share.json")),
              let share = try? JSONDecoder().decode(Share.self, from: data) else { return nil }
        return (share, at)
    }

    static func remove(_ id: String) {
        guard let folder = folder() else { return }
        try? FileManager.default.removeItem(at: folder.appendingPathComponent(id, isDirectory: true))
    }

    /// What an extension that was stopped halfway left behind. An hour: one that is still copying is left alone.
    static func removeAbandoned() {
        guard let folder = folder(), let names = try? FileManager.default.contentsOfDirectory(atPath: folder.path) else { return }
        for name in names where name.hasPrefix(".") {
            let made = Double(name.dropFirst().prefix(13)) ?? 0
            if Date().timeIntervalSince1970 * 1000 - made > 3_600_000 { remove(name) }
        }
    }
}
