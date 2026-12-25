import UIKit
import Capacitor

/// "Share → Forsion", the app's half. iOS runs the share extension (ShareExtension/) in its own process and does not let it
/// open the app, so a share waits in the App Group until the app is in front. It reaches the page as the same `shared`
/// event Android sends (ShareInboxPlugin.kt; page side: mobile/src/shareInbox.tsx), with two differences: `subject` comes
/// separately, and there is an `id` to answer with `done`.
///
/// Several shares can be waiting. They are offered one at a time, the next after `done`: the page asks where each one goes,
/// and a second question would replace the first. A share is deleted on `done` and not before, so one whose question was
/// never answered (the app was closed, the page reloaded) is asked again.
@objc(ShareInboxPlugin)
class ShareInboxPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "ShareInboxPlugin"
    let jsName = "ShareInbox"
    let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "done", returnType: CAPPluginReturnPromise)]

    // Main thread only.
    private var listening = false
    private var offered: String?
    /// Answered in this process and not to be offered again: those the page could not place (a note that would not save) are
    /// kept for the next launch, and one that could not be deleted must not come straight back.
    private var answered: Set<String> = []

    override func load() {
        NotificationCenter.default.addObserver(self, selector: #selector(offer), name: UIApplication.didBecomeActiveNotification, object: nil)
        DispatchQueue.global(qos: .utility).async { ShareInbox.removeAbandoned() }
    }

    /// The page is up, for the first time or again after a reload; whatever an earlier page was asked is open again.
    override func addListener(_ call: CAPPluginCall) {
        super.addListener(call)
        DispatchQueue.main.async { [weak self] in
            self?.listening = true
            self?.offered = nil
            self?.offer()
        }
    }

    @objc private func offer() {
        guard listening, offered == nil else { return }
        for id in ShareInbox.waiting() where !answered.contains(id) {
            guard let (share, folder) = ShareInbox.read(id) else {
                CAPLog.print("ShareInbox: cannot read", id)
                continue
            }
            offered = id
            notifyListeners("shared", data: [
                "id": id,
                "subject": share.subject,
                "text": share.text,
                "files": share.documents.map { doc -> JSObject in
                    ["uri": folder.appendingPathComponent(doc.file, isDirectory: false).absoluteString, "name": doc.name, "type": doc.type, "size": doc.size]
                },
                "skipped": share.skipped,
            ])
            return
        }
    }

    /// `kept`: the share was not placed, do not delete it.
    @objc func done(_ call: CAPPluginCall) {
        let id = call.getString("id")
        let kept = call.getBool("kept") ?? false
        DispatchQueue.main.async { [weak self] in
            if let self, let id, id == self.offered {
                self.answered.insert(id)
                if !kept { ShareInbox.remove(id) }
                self.offered = nil
                self.offer()
            }
            call.resolve()
        }
    }
}
