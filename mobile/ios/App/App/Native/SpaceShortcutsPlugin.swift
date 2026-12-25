import UIKit
import Capacitor

/// Hold the app icon → the Spaces, most recently used first (page side: mobile/src/spaceShortcuts.ts, which orders them).
/// Same name and `setSpaces` as Android's SpaceShortcutsPlugin.java. iOS has no way to put one Space on the home screen
/// and no window per Space, so there is no `pin`; a tapped entry comes back to the page as `open` and the page switches.
@objc(SpaceShortcutsPlugin)
class SpaceShortcutsPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "SpaceShortcutsPlugin"
    let jsName = "SpaceShortcuts"
    let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "setSpaces", returnType: CAPPluginReturnPromise)]

    private static let type = "com.forsion.tangu.space"
    /// What the home screen shows; it silently drops the rest.
    private static let max = 4

    @objc func setSpaces(_ call: CAPPluginCall) {
        let items = (call.getArray("spaces") ?? []).compactMap { item -> UIApplicationShortcutItem? in
            guard let space = item as? JSObject, let id = space["id"] as? String, !id.isEmpty,
                  let label = space["label"] as? String, !label.isEmpty else { return nil }
            return UIApplicationShortcutItem(type: Self.type, localizedTitle: label, localizedSubtitle: nil,
                                             icon: UIApplicationShortcutIcon(systemImageName: "square.stack"),
                                             userInfo: ["id": id as NSString])
        }.prefix(Self.max)
        DispatchQueue.main.async {
            UIApplication.shared.shortcutItems = Array(items)
            call.resolve(["published": items.count, "max": Self.max])
        }
    }

    /// From SceneDelegate. Kept until the page listens: at a cold start the tap is here long before the page is.
    func open(_ item: UIApplicationShortcutItem) -> Bool {
        guard item.type == Self.type, let id = item.userInfo?["id"] as? String else { return false }
        notifyListeners("open", data: ["id": id], retainUntilConsumed: true)
        return true
    }
}
