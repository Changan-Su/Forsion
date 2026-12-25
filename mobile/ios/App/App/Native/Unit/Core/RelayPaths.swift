import Foundation

/// What the relay may be asked to fetch. Same rules as Android's RelayPaths.java and desktop/shared/relayPaths.ts, held
/// together by one table of cases: mobile/android/app/src/test/resources/relay-paths.json. Change all three together.
///
/// Requests only go to `{apiBase}/units/{unitId}/proxy{path}`, with path one of:
///   /engine · /engine/… · /engine?… · /unit/remote-access · /unit/remote-access/request
/// Works on bytes: Swift compares strings by canonical equivalence, which has no place in a gate.
enum RelayPaths {
    static let maxPath = 8192

    /// A lowercase uuid.
    static func isUnitId(_ id: String?) -> Bool {
        guard let bytes = id.map({ Array($0.utf8) }), bytes.count == 36 else { return false }
        return bytes.enumerated().allSatisfy { index, byte in
            [8, 13, 18, 23].contains(index) ? byte == UInt8(ascii: "-") : isDigit(byte) || (0x61...0x66).contains(byte)
        }
    }

    static func check(unitId: String?, path: String?) -> Bool {
        isUnitId(unitId) && checkPath(path)
    }

    static func checkPath(_ path: String?) -> Bool {
        guard let bytes = path.map({ Array($0.utf8) }), bytes.first == slash, bytes.count <= maxPath,
              bytes.allSatisfy(isAllowed) else { return false }
        for (index, byte) in bytes.enumerated() where byte == percent {
            guard index + 2 < bytes.count, hex(bytes[index + 1]) != nil, hex(bytes[index + 2]) != nil else { return false }
        }
        let query = bytes.firstIndex(of: UInt8(ascii: "?"))
        let part = bytes[..<(query ?? bytes.count)]
        let text = String(decoding: part, as: UTF8.self)
        let remote = text == "/unit/remote-access" || text == "/unit/remote-access/request"
        guard text == "/engine" || text.hasPrefix("/engine/") || (remote && query == nil) else { return false }

        let segments = part.dropFirst().split(separator: slash, omittingEmptySubsequences: false)
        for (index, segment) in segments.enumerated() {
            if segment.isEmpty && index != segments.count - 1 { return false }
            guard let decoded = decode(segment) else { return false }
            if decoded == [dot] || decoded == [dot, dot] { return false }
        }
        return true
    }

    /// The address the app was built with: https, or http to this machine for the test benches. nil = nothing is sent.
    static func checkApiBase(_ raw: String?) -> String? {
        guard var base = raw?.trimmingCharacters(in: .whitespacesAndNewlines) else { return nil }
        while base.hasSuffix("/") { base.removeLast() }
        guard base.utf8.allSatisfy({ (0x21...0x7e).contains($0) }), !base.contains(where: { "?#@".contains($0) }),
              let url = URL(string: base), let host = url.host, !host.isEmpty else { return nil }
        if base.hasPrefix("https://") { return base }
        return base.hasPrefix("http://") && ["localhost", "127.0.0.1", "10.0.2.2"].contains(host) ? base : nil
    }

    private static let slash = UInt8(ascii: "/")
    private static let percent = UInt8(ascii: "%")
    private static let dot = UInt8(ascii: ".")
    /// RFC 3986 pchar, `/` and `?`: no `#`, backslash, blank, control character or non-ASCII.
    private static let marks = Set("._~!$&'()*+,;=:@/%?-".utf8)

    private static func isDigit(_ byte: UInt8) -> Bool { (0x30...0x39).contains(byte) }

    private static func isAllowed(_ byte: UInt8) -> Bool {
        isDigit(byte) || (0x41...0x5a).contains(byte) || (0x61...0x7a).contains(byte) || marks.contains(byte)
    }

    private static func hex(_ byte: UInt8) -> UInt8? {
        switch byte {
        case 0x30...0x39: return byte - 0x30
        case 0x41...0x46: return byte - 0x37
        case 0x61...0x66: return byte - 0x57
        default: return nil
        }
    }

    /// One path segment without its percent encoding; nil when it hides a slash, a backslash or a control character.
    private static func decode(_ segment: ArraySlice<UInt8>) -> [UInt8]? {
        var out: [UInt8] = []
        var index = segment.startIndex
        while index < segment.endIndex {
            guard segment[index] == percent else { out.append(segment[index]); index += 1; continue }
            guard let high = hex(segment[index + 1]), let low = hex(segment[index + 2]) else { return nil }
            let byte = high << 4 | low
            if byte < 0x20 || byte == 0x7f || byte == slash || byte == UInt8(ascii: "\\") { return nil }
            out.append(byte)
            index += 3
        }
        return out
    }
}
