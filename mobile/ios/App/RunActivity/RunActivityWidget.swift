import ActivityKit
import SwiftUI
import WidgetKit

@main
struct RunActivityBundle: WidgetBundle {
    var body: some Widget { RunActivityWidget() }
}

/// Draws RunActivityAttributes on the Lock Screen and in the Dynamic Island. Out of date (the app was stopped and nobody can
/// say how the run is going), it says to open Forsion and shows neither the last step nor a running clock.
struct RunActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: RunActivityAttributes.self) { context in
            let run = Run(context)
            HStack(spacing: 12) {
                run.symbol.font(.title2)
                VStack(alignment: .leading, spacing: 2) {
                    Text(run.state.title).font(.headline).lineLimit(1)
                    Text(run.text).font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
                    if let sub = run.sub { Text(sub).font(.caption).foregroundStyle(.secondary) }
                }
                Spacer(minLength: 8)
                run.short.font(.subheadline)
            }
            .padding()
            .widgetURL(run.url)
        } dynamicIsland: { context in
            let run = Run(context)
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) { run.symbol.font(.title2).padding(.leading, 4) }
                DynamicIslandExpandedRegion(.trailing) { run.short.font(.subheadline).padding(.trailing, 4) }
                DynamicIslandExpandedRegion(.center) { Text(run.state.title).font(.headline).lineLimit(1) }
                DynamicIslandExpandedRegion(.bottom) {
                    VStack(spacing: 2) {
                        Text(run.text).font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
                        if let sub = run.sub { Text(sub).font(.caption).foregroundStyle(.secondary) }
                    }
                }
            } compactLeading: {
                run.symbol
            } compactTrailing: {
                run.short.font(.caption)
            } minimal: {
                run.symbol
            }
            .widgetURL(run.url)
        }
    }
}

private struct Run {
    let state: RunActivityAttributes.ContentState
    let stale: Bool

    init(_ context: ActivityViewContext<RunActivityAttributes>) {
        state = context.state
        stale = context.isStale
    }

    var text: String { stale ? state.staleText : state.text }
    var sub: String? { stale || state.sub.isEmpty ? nil : state.sub }

    var symbol: Image {
        if stale { return Image(systemName: "arrow.up.forward.app") }
        switch state.phase {
        case .running: return Image(systemName: "ellipsis.circle")
        case .waiting: return Image(systemName: "hand.raised")
        case .done: return Image(systemName: "checkmark.circle")
        case .failed: return Image(systemName: "exclamationmark.triangle")
        case .stopped: return Image(systemName: "stop.circle")
        }
    }

    @ViewBuilder var short: some View {
        if !stale {
            if !state.chip.isEmpty {
                Text(state.chip).lineLimit(1)
            } else if state.phase == .running {
                // A timer text takes all the width it can get.
                Text(timerInterval: state.since...Date.distantFuture, countsDown: false).monospacedDigit().multilineTextAlignment(.trailing).frame(width: 52)
            }
        }
    }

    var url: URL? {
        var link = URLComponents()
        link.scheme = "tangu"
        link.host = "session"
        link.queryItems = [URLQueryItem(name: "id", value: state.sessionId)]
        return link.url
    }
}
