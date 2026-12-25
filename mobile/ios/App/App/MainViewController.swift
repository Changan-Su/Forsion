import UIKit
import WebKit
import Capacitor

/// The Capacitor page plus what the page cannot do for itself on iOS.
class MainViewController: CAPBridgeViewController {
    private var pageColor: NSKeyValueObservation?

    override func capacitorDidLoad() {
        MainPageOnly.install(in: webView)
        // One line each. The files are in Native/: the Xcode project takes in whatever that folder holds.
        let plugins: [CAPPlugin] = [
            NativeBackPlugin(),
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
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        follow(webView?.underPageBackgroundColor)
    }

    private func follow(_ color: UIColor?) {
        guard let color else { return }
        view.window?.backgroundColor = color
        var (red, green, blue, alpha): (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
        guard color.getRed(&red, green: &green, blue: &blue, alpha: &alpha) else { return }
        let luminance = 0.299 * red + 0.587 * green + 0.114 * blue
        bridge?.statusBarStyle = luminance < 0.5 ? .lightContent : .darkContent
    }
}
