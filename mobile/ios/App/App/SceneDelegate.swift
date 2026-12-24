import UIKit
import Capacitor

/// Apps built with the iOS 27 SDK are stopped at launch unless they adopt the UIScene life cycle, and the Capacitor 7
/// template does not. Main.storyboard still makes the window. Once a scene is adopted, UIKit hands links to it and no
/// longer to AppDelegate, so they are passed on here: `tangu://auth-callback` (sign-in) arrives this way.
class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        // The link that started the app: Capacitor keeps it for the page, but only once its plugins are there, and they come
        // with the root view. Passed on before that, a sign-in finished in the browser would be lost.
        window?.rootViewController?.loadViewIfNeeded()
        open(connectionOptions.urlContexts)
        connectionOptions.userActivities.forEach(resume)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        open(URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        resume(userActivity)
    }

    private func open(_ contexts: Set<UIOpenURLContext>) {
        for context in contexts {
            _ = ApplicationDelegateProxy.shared.application(UIApplication.shared, open: context.url, options: [:])
        }
    }

    private func resume(_ activity: NSUserActivity) {
        _ = ApplicationDelegateProxy.shared.application(UIApplication.shared, continue: activity, restorationHandler: { _ in })
    }
}
