import UIKit
import Capacitor

/// The home screen icon follows Settings → Appearance → App icon (page side: mobile/src/launcherIcon.ts). Same name and
/// call as Android's LauncherIconPlugin.kt. Only icons shipped in the app can be used: one app icon set per built-in icon
/// in Assets.xcassets, named in the build setting ASSETCATALOG_COMPILER_ALTERNATE_APPICON_NAMES.
@objc(LauncherIconPlugin)
class LauncherIconPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "LauncherIconPlugin"
    let jsName = "LauncherIcon"
    let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "set", returnType: CAPPluginReturnPromise)]

    /// Icon id (key in desktop/frontend/src/appearance/builtins.ts) → icon set. Any other id is the default icon.
    private static let icons = ["builtin:arioso": "AppIconArioso"]

    @objc func set(_ call: CAPPluginCall) {
        let want = call.getString("id").flatMap { Self.icons[$0] }
        DispatchQueue.main.async {
            let app = UIApplication.shared
            // iOS shows an alert for every change, also for a change to the icon already in use.
            guard app.supportsAlternateIcons, app.alternateIconName != want else { return call.resolve(["changed": false]) }
            app.setAlternateIconName(want) { error in
                if let error { call.reject("LauncherIcon.set failed: \(error.localizedDescription)", nil, error) } else { call.resolve(["changed": true]) }
            }
        }
    }
}
