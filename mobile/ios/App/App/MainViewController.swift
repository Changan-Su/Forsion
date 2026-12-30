import UIKit
import WebKit
import Capacitor

/// The Capacitor page plus what the page cannot do for itself on iOS.
class MainViewController: CAPBridgeViewController {
    private var pageColor: NSKeyValueObservation?
    private var pageLoad: NSKeyValueObservation?

    override func capacitorDidLoad() {
        MainPageOnly.install(in: webView)
        // One line each. The files are in Native/: the Xcode project takes in whatever that folder holds.
        let plugins: [CAPPlugin] = [
            NativeBackPlugin(),
            ShareInboxPlugin(),
            LiveIslandPlugin(),
            UnitPlugin(),
            DownloadsPlugin(),
            MarketDownloadPlugin(),
            SpaceShortcutsPlugin(),
            LauncherIconPlugin(),
        ]
        plugins.forEach { bridge?.registerPluginInstance($0) }
        // The app has its own light / dark choice, so the clock and battery follow the page and not the system. The
        // window shows round the keyboard's rounded corners while the page is shortened for it: same colour.
        pageColor = webView?.observe(\.underPageBackgroundColor, options: [.initial, .new]) { [weak self] webView, _ in
            self?.follow(webView.underPageBackgroundColor)
        }
        pageLoad = webView?.observe(\.isLoading, options: .new) { [weak self] _, change in
            if change.newValue == false { self?.giveSafeArea() }
        }
        NotificationCenter.default.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
            self?.giveSafeArea()
        }
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        follow(webView?.underPageBackgroundColor)
    }

    /// A page reloaded before WebKit first told it the safe area can be left with 0 until something else changes it, the
    /// keyboard for one; its titles are under the status bar till then. WebKit tells the page again when the area changes,
    /// so a pixel is added or taken away until the page has it. A change made too soon after the load is lost as well.
    /// Called again when the app becomes active: under a system prompt the tries can run out without effect.
    private func giveSafeArea(tries: Int = 20) {
        guard tries > 0, let webView, webView.safeAreaInsets.top + webView.safeAreaInsets.bottom > 1 else { return }
        webView.evaluateJavaScript(Self.pageSafeArea) { [weak self] area, _ in
            guard let self, (area as? Double ?? 0) == 0 else { return }
            additionalSafeAreaInsets.top = additionalSafeAreaInsets.top == 0 ? 1 / traitCollection.displayScale : 0
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in self?.giveSafeArea(tries: tries - 1) }
        }
    }

    private static let pageSafeArea = """
        (() => {
          const probe = document.createElement('div')
          probe.style.cssText = 'position:fixed;visibility:hidden;padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom)'
          document.documentElement.append(probe)
          const { paddingTop, paddingBottom } = getComputedStyle(probe)
          probe.remove()
          return parseFloat(paddingTop) + parseFloat(paddingBottom)
        })()
        """

    private func follow(_ color: UIColor?) {
        guard let color else { return }
        view.window?.backgroundColor = color
        var (red, green, blue, alpha): (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
        guard color.getRed(&red, green: &green, blue: &blue, alpha: &alpha) else { return }
        let luminance = 0.299 * red + 0.587 * green + 0.114 * blue
        bridge?.statusBarStyle = luminance < 0.5 ? .lightContent : .darkContent
    }
}
