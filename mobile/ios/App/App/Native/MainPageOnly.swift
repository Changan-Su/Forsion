import Capacitor
import WebKit

/// Lets only the app's own page call native code. Android's bridge does this itself (main frame, app origin); on iOS
/// Capacitor takes messages from every frame, so a web page shown inside a note or a chat could call any plugin.
final class MainPageOnly: NSObject, WKScriptMessageHandler {
    private static let handler = "bridge"
    private let bridge: WKScriptMessageHandler

    private init(_ bridge: WKScriptMessageHandler) {
        self.bridge = bridge
    }

    /// Call before the page loads. Without it no plugin may be used, hence the precondition.
    static func install(in webView: WKWebView?) {
        guard let webView, let bridge = webView.navigationDelegate as? WebViewDelegationHandler else {
            preconditionFailure("Capacitor's message handler is not where it used to be")
        }
        let content = webView.configuration.userContentController
        content.removeScriptMessageHandler(forName: handler)
        content.add(MainPageOnly(bridge), name: handler)
    }

    func userContentController(_ content: WKUserContentController, didReceive message: WKScriptMessage) {
        let frame = message.frameInfo, origin = frame.securityOrigin
        guard frame.isMainFrame, origin.protocol == "capacitor", origin.host == "localhost", origin.port == 0 else {
            CAPLog.print("Refused a native call from a frame that is not the app's page")
            return
        }
        bridge.userContentController(content, didReceive: message)
    }
}
