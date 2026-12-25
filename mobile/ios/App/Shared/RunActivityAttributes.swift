import ActivityKit
import Foundation

/// The Live Activity of a running agent: LiveIslandPlugin.swift starts and updates it, RunActivity/ draws it. All wording
/// comes from the page (mobile/src/liveIsland.ts), in the language chosen there.
struct RunActivityAttributes: ActivityAttributes {
    enum Phase: String, Codable {
        case running, waiting, done, failed, stopped
    }

    struct ContentState: Codable, Hashable {
        var phase: Phase
        var sessionId: String
        var title: String
        var text: String
        /// A few characters for the Dynamic Island. Empty = show how long it has been running.
        var chip: String
        /// How many other chats are running.
        var sub: String
        var since: Date
        /// Shown instead of `text` once the content is out of date.
        var staleText: String
    }
}
