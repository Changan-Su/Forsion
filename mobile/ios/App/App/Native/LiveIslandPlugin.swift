import ActivityKit
import UIKit
import UserNotifications
import Capacitor

/// What a running agent is doing, on the Lock Screen and in the Dynamic Island (a Live Activity), and local notifications:
/// "waiting for you" with Allow / Deny, "done", and the app's own notices. The page decides all of it, as on Android
/// (LiveIslandPlugin.java; page side: mobile/src/liveIsland.ts).
///
/// iOS suspends the app soon after it leaves the screen, and from then on the page can neither update the activity nor post
/// anything. So the content carries a date after which it is shown as out of date ("Open Forsion to view"): moved ahead
/// while the app is in front, and fixed to the end of the time iOS grants once it is not. iOS 27 shows it two minutes after
/// the last update at the earliest, whatever the date.
@objc(LiveIslandPlugin)
class LiveIslandPlugin: CAPPlugin, CAPBridgedPlugin, NotificationHandlerProtocol {
    let identifier = "LiveIslandPlugin"
    let jsName = "LiveIsland"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "show", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "notice", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "reset", returnType: CAPPluginReturnPromise),
    ]

    private typealias Content = RunActivityAttributes.ContentState

    private struct Ask: Equatable {
        let messageId: String
        let approvalId: String
        let allow: Bool
        let detail: String
    }

    private enum Id {
        static let run = "run"
        static let notice = "notice:"
        static let allowDeny = "run.allow-deny"
        static let deny = "run.deny"
    }

    /// How long content counts as current while the app is in front; renewed every `renewal` seconds.
    private static let current: TimeInterval = 150
    private static let renewal: TimeInterval = 60

    // Main thread only.
    private var shown: (content: Content, ask: Ask?)?
    private var notified: String?
    private var labels: [String] = []
    private var timer: Timer?
    private var background = UIBackgroundTaskIdentifier.invalid
    /// Set while the app is not in front: when iOS stops it.
    private var stops: Date?
    /// Activity calls are asynchronous; one after the other, or an update could land after the end.
    private var last: Task<Void, Never>?
    /// Counts drawings, so that one with a newer behind it in the queue is skipped.
    private var drawing = 0

    override func load() {
        bridge?.notificationRouter.localNotificationHandler = self
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(entered), name: UIApplication.didBecomeActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(left), name: UIApplication.didEnterBackgroundNotification, object: nil)
        center.addObserver(self, selector: #selector(opened(_:)), name: .capacitorOpenURL, object: nil)
    }

    // MARK: Page → system

    @objc func show(_ call: CAPPluginCall) {
        let text = { (key: String, limit: Int) in String((call.getString(key) ?? "").prefix(limit)) }
        let done = call.getBool("done") ?? false
        let quiet = call.getBool("quiet") ?? false
        let chip = text("chip", 20)
        let content = Content(
            phase: done ? RunActivityAttributes.Phase(rawValue: text("outcome", 20)) ?? .done : chip.isEmpty ? .running : .waiting,
            sessionId: text("sessionId", 200), title: text("title", 200), text: text("text", 300), chip: chip, sub: text("sub", 100),
            since: Date(timeIntervalSince1970: (call.getDouble("since") ?? 0) / 1000), staleText: text("staleText", 100))
        let ask = call.getObject("ask").flatMap { ask -> Ask? in
            guard let message = ask["messageId"] as? String, let approval = ask["approvalId"] as? String else { return nil }
            return Ask(messageId: message, approvalId: approval, allow: ask["allow"] as? Bool ?? false, detail: ask["detail"] as? String ?? "")
        }
        let labels = [text("allowLabel", 40), text("denyLabel", 40)]
        DispatchQueue.main.async { [self] in
            if done {
                shown = nil
                finish(quiet ? nil : content)
                withdraw()
                if !quiet, !inFront { post(content, nil) }
            } else {
                register(labels)
                shown = (content, ask)
                askOnce()
                draw(content)
                if content.phase == .waiting { if !inFront { announce() } } else { withdraw() }
            }
            keepRenewing()
            call.resolve()
        }
    }

    /// `posted`: whether it was handed to the system (not with the app in front, not without permission).
    @objc func notice(_ call: CAPPluginCall) {
        let content = UNMutableNotificationContent()
        content.title = call.getString("title") ?? ""
        content.body = call.getString("text") ?? ""
        content.sound = .default
        let tag = call.getString("tag") ?? "app"
        let id = "\(Id.notice)\(tag.count):\(tag)\(call.getString("key") ?? "")"
        DispatchQueue.main.async { [self] in
            guard !inFront else { return call.resolve(["posted": false]) }
            let center = UNUserNotificationCenter.current()
            center.getNotificationSettings { settings in
                guard settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional else { return call.resolve(["posted": false]) }
                DispatchQueue.main.async {
                    guard !self.inFront else { return call.resolve(["posted": false]) }
                    center.add(UNNotificationRequest(identifier: id, content: content, trigger: nil)) { call.resolve(["posted": $0 == nil]) }
                }
            }
        }
    }

    /// A page that has shown nothing yet: whatever is still up is from before it.
    @objc func reset(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [self] in
            shown = nil
            keepRenewing()
            clearActivities()
            withdraw()
            call.resolve()
        }
    }

    // MARK: Live Activity

    private func enqueue(_ work: @escaping () async -> Void) {
        let before = last
        last = Task { await before?.value; await work() }
    }

    private func draw(_ content: Content) {
        let next = ActivityContent(state: content, staleDate: stops ?? Date().addingTimeInterval(Self.current))
        drawing += 1
        let mine = drawing
        enqueue { [weak self] in
            guard let (newest, inFront) = await MainActor.run(body: { self.map { ($0.drawing, $0.inFront) } }), mine == newest else { return }
            if let activity = Self.live() {
                await activity.update(next)
            } else if inFront, ActivityAuthorizationInfo().areActivitiesEnabled {
                do { _ = try Activity.request(attributes: RunActivityAttributes(), content: next) } catch { CAPLog.print("LiveIsland:", error.localizedDescription) }
            }
        }
    }

    /// nil = take it away at once.
    private func finish(_ content: Content?) {
        enqueue {
            guard let activity = Self.live() else { return }
            if let content {
                await activity.end(ActivityContent(state: content, staleDate: nil), dismissalPolicy: .after(Date().addingTimeInterval(3600)))
            } else {
                await activity.end(nil, dismissalPolicy: .immediate)
            }
        }
    }

    private func clearActivities() {
        enqueue { for activity in Activity<RunActivityAttributes>.activities { await activity.end(nil, dismissalPolicy: .immediate) } }
    }

    private static func live() -> Activity<RunActivityAttributes>? {
        Activity<RunActivityAttributes>.activities.first { $0.activityState == .active || $0.activityState == .stale }
    }

    private func keepRenewing() {
        timer?.invalidate()
        timer = nil
        guard shown != nil, stops == nil else { return }
        timer = Timer.scheduledTimer(withTimeInterval: Self.renewal, repeats: true) { [weak self] _ in
            if let self, let shown = self.shown { self.draw(shown.content) }
        }
    }

    // MARK: Leaving and coming back

    private var inFront: Bool { UIApplication.shared.applicationState != .background }

    @objc private func left() {
        guard let shown else { return }
        // Some more seconds for the page: an answer that is nearly there still arrives, and so does a question.
        let app = UIApplication.shared
        endBackground()
        background = app.beginBackgroundTask { [weak self] in self?.endBackground() }
        // Given back before iOS asks for it: an app that is slow to answer then is ended, and its page is lost.
        let seconds = min(max(app.backgroundTimeRemaining - 5, 5), 25)
        let end = Date().addingTimeInterval(seconds)
        stops = end
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { [weak self] in
            if let self, self.stops == end { self.endBackground() }
        }
        keepRenewing()
        draw(shown.content)
        if shown.content.phase == .waiting { announce() }
    }

    @objc private func entered() {
        stops = nil
        endBackground()
        withdraw()
        UNUserNotificationCenter.current().getDeliveredNotifications { delivered in
            let notices = delivered.map(\.request.identifier).filter { $0.hasPrefix(Id.notice) }
            UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: notices)
        }
        // A "done" that has now been seen. A run is not drawn again from here: it may have ended while the app was stopped, and
        // the page reports it once it has caught up.
        if shown == nil { clearActivities() }
        keepRenewing()
    }

    private func endBackground() {
        guard background != .invalid else { return }
        UIApplication.shared.endBackgroundTask(background)
        background = .invalid
    }

    // MARK: Notifications of the run

    /// Asked for when an agent first runs with the app in front, the first time there is something to notify about.
    private func askOnce() {
        guard UIApplication.shared.applicationState == .active else { return }
        let center = UNUserNotificationCenter.current()
        center.getNotificationSettings { settings in
            if settings.authorizationStatus == .notDetermined { center.requestAuthorization(options: [.alert, .sound]) { _, _ in } }
        }
    }

    private func register(_ labels: [String]) {
        guard labels != self.labels else { return }
        self.labels = labels
        // `.foreground`: only an app in front can be relied on to still have its page and send the answer. It also means the
        // phone is unlocked first.
        let allow = UNNotificationAction(identifier: "approve", title: labels[0], options: [.foreground])
        let deny = UNNotificationAction(identifier: "reject", title: labels[1], options: [.foreground, .destructive])
        UNUserNotificationCenter.current().setNotificationCategories([
            UNNotificationCategory(identifier: Id.allowDeny, actions: [allow, deny], intentIdentifiers: []),
            UNNotificationCategory(identifier: Id.deny, actions: [deny], intentIdentifiers: []),
        ])
    }

    /// Once per question.
    private func announce() {
        guard let shown else { return }
        let key = [shown.content.sessionId, shown.ask?.approvalId ?? shown.content.text].joined(separator: "\n")
        guard key != notified else { return }
        notified = key
        post(shown.content, shown.ask)
    }

    private func post(_ run: Content, _ ask: Ask?) {
        let content = UNMutableNotificationContent()
        content.title = run.title
        content.body = [run.text, ask?.detail ?? ""].filter { !$0.isEmpty }.joined(separator: "\n")
        content.sound = .default
        content.userInfo = ["sessionId": run.sessionId, "messageId": ask?.messageId ?? "", "approvalId": ask?.approvalId ?? ""]
        let center = UNUserNotificationCenter.current()
        center.getNotificationSettings { settings in
            // With previews switched off the command is not on the notification, so it cannot be allowed there.
            if let ask { content.categoryIdentifier = ask.allow && settings.showPreviewsSetting != .never ? Id.allowDeny : Id.deny }
            DispatchQueue.main.async {
                // Back in front in the meantime: the page shows it.
                if !self.inFront { center.add(UNNotificationRequest(identifier: Id.run, content: content, trigger: nil)) }
            }
        }
    }

    private func withdraw() {
        notified = nil
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: [Id.run])
    }

    // MARK: System → page

    /// The page shows its own card.
    func willPresent(notification: UNNotification) -> UNNotificationPresentationOptions { [] }

    func didReceive(response: UNNotificationResponse) {
        let request = response.notification.request
        guard request.identifier == Id.run, let sessionId = request.content.userInfo["sessionId"] as? String else { return }
        switch response.actionIdentifier {
        case UNNotificationDefaultActionIdentifier: open(sessionId)
        case "approve", "reject":
            // Kept until the page listens: the button can be what starts the app.
            notifyListeners("answer", data: [
                "sessionId": sessionId, "action": response.actionIdentifier,
                "messageId": request.content.userInfo["messageId"] as? String ?? "",
                "approvalId": request.content.userInfo["approvalId"] as? String ?? "",
            ], retainUntilConsumed: true)
        default: break
        }
    }

    /// A tap on the activity: `tangu://session?id=…`, the same address as Android's.
    @objc private func opened(_ note: Notification) {
        guard let url = (note.object as? [String: Any])?["url"] as? URL, url.scheme == "tangu", url.host == "session",
              let id = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "id" })?.value else { return }
        open(id)
    }

    private func open(_ sessionId: String) {
        guard !sessionId.isEmpty else { return }
        notifyListeners("openSession", data: ["id": sessionId], retainUntilConsumed: true)
    }
}
