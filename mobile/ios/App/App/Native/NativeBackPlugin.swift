import UIKit
import Capacitor

/// The swipe from the left edge, reported to the page the way Android's NativeBackPlugin.kt reports the system back
/// (page side: mobile/src/nativeBack.ts). What a back does is decided in the page, by the same chain on both systems.
/// iOS has no back of its own to fall back on, so a finished swipe is an event here as well (`commit`).
@objc(NativeBackPlugin)
class NativeBackPlugin: CAPPlugin, CAPBridgedPlugin, UIGestureRecognizerDelegate {
    let identifier = "NativeBackPlugin"
    let jsName = "NativeBack"
    let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "edges", returnType: CAPPluginReturnPromise)]

    /// Stretches of the left edge that belong to a drawing canvas, as fractions of the page's height. Main thread only.
    private var canvas: [ClosedRange<CGFloat>] = []

    override func load() {
        DispatchQueue.main.async { [weak self] in
            guard let self, let webView = self.webView else { return }
            let pan = UIScreenEdgePanGestureRecognizer(target: self, action: #selector(self.swiped(_:)))
            pan.edges = .left
            pan.delegate = self
            webView.addGestureRecognizer(pan)
        }
    }

    @objc private func swiped(_ pan: UIScreenEdgePanGestureRecognizer) {
        guard let view = pan.view, view.bounds.width > 0 else { return }
        let x = min(max(pan.location(in: view).x / view.bounds.width, 0), 1)
        switch pan.state {
        case .began: send("start", x)
        case .changed: send("progress", x)
        case .ended:
            // far enough, or let go while still moving right
            let speed = pan.velocity(in: view).x
            send(speed > 500 || (x > 0.35 && speed > -100) ? "commit" : "cancel", x)
        case .cancelled, .failed: send("cancel", x)
        default: break
        }
    }

    private func send(_ phase: String, _ x: CGFloat) {
        notifyListeners("gesture", data: ["phase": phase, "edge": "left", "x": Double(x)])
    }

    @objc func edges(_ call: CAPPluginCall) {
        let ranges = (call.getArray("left") ?? []).compactMap { item -> ClosedRange<CGFloat>? in
            guard let band = item as? JSObject, let top = (band["top"] as? NSNumber)?.doubleValue,
                  let bottom = (band["bottom"] as? NSNumber)?.doubleValue, top >= 0, bottom <= 1, top < bottom else { return nil }
            return CGFloat(top)...CGFloat(bottom)
        }
        DispatchQueue.main.async { [weak self] in
            self?.canvas = ranges
            call.resolve()
        }
    }

    /// The web view's own recognizers wait for this one, as everything does for UINavigationController's. Left to race,
    /// the page's horizontal drag wins some swipes and the page is never told how those ended.
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
        true
    }

    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        guard let view = gestureRecognizer.view, view.bounds.height > 0 else { return true }
        let y = gestureRecognizer.location(in: view).y / view.bounds.height
        return !canvas.contains { $0.contains(y) }
    }
}
