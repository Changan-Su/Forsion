import UIKit
import Capacitor
import ImageIO
import Photos
import UniformTypeIdentifiers

/// Saves bytes from the page to a place the user picks (page side: mobile/src/saveDownload.ts). Same calls as Android's
/// DownloadsPlugin.java; Android writes to the system Downloads folder, iOS has none, so `finish` asks where to.
///
/// | method                  | result / reject code                                                              |
/// |-------------------------|-----------------------------------------------------------------------------------|
/// | begin({name, size})     | {id}; too_large / busy / not_saved                                                 |
/// | append({id, data})      | {written}, data = one base64 chunk; not_found / bad_request / too_large / not_saved |
/// | finish({id})            | {name, size, to: files / photos / shared} or {name, cancelled: true};              |
/// |                         | not_found / photos_denied / not_saved. Resolves once the user is done.             |
/// | abort({id})             | {ok}                                                                              |
///
/// Each file is written to its own folder under tmp/forsion-downloads and removed whatever the outcome. The root is
/// emptied at launch, for an app that was killed half way.
@objc(DownloadsPlugin)
class DownloadsPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "DownloadsPlugin"
    let jsName = "ForsionDownloads"
    let pluginMethods: [CAPPluginMethod] = ["begin", "append", "finish", "abort"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }

    /// Same value as NATIVE_DOWNLOAD_MAX_BYTES (desktop/frontend/src/services/nativeDownload.ts).
    private static let maxBytes = 50 * 1024 * 1024
    private static let maxOpen = 16
    private static let root = FileManager.default.temporaryDirectory.appendingPathComponent("forsion-downloads", isDirectory: true)

    private final class Pending {
        let file: URL
        let handle: FileHandle
        var written = 0

        init(file: URL, handle: FileHandle) {
            self.file = file
            self.handle = handle
        }
    }

    /// Only on `io`: chunks stay in order, and disk work stays off the queue every plugin shares.
    private var open: [String: Pending] = [:]
    /// Written files whose sheet is up or waiting. They take disk space as well, so they count towards maxOpen.
    private var asking = 0
    private let io = DispatchQueue(label: "forsion-downloads")
    private let sheet = SaveSheet()

    override func load() {
        io.async { try? FileManager.default.removeItem(at: Self.root) }
    }

    /// The page is loading again: nobody is left to finish what it was writing, and no sheet should come up for what
    /// was waiting. The sheet on screen stays the user's to answer. Never answers for the navigation.
    override func shouldOverrideLoad(_ navigationAction: WKNavigationAction) -> NSNumber? {
        if navigationAction.navigationType == .reload, navigationAction.targetFrame?.isMainFrame == true {
            io.async { self.open.keys.forEach(self.drop) }
            sheet.dropWaiting()
        }
        return nil
    }

    @objc func begin(_ call: CAPPluginCall) {
        // The page has cleaned the name already (iosFileName); this only keeps it from leaving its folder.
        let last = ((call.getString("name") ?? "") as NSString).lastPathComponent
        let name = ["", ".", "..", "/"].contains(last) ? "download" : last
        if (call.getDouble("size") ?? 0) > Double(Self.maxBytes) { return tooLarge(call) }
        io.async {
            guard self.open.count + self.asking < Self.maxOpen else { return call.reject("Too many unfinished downloads", "busy") }
            let id = UUID().uuidString
            let folder = Self.root.appendingPathComponent(id, isDirectory: true)
            let file = folder.appendingPathComponent(name)
            do {
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                try Data().write(to: file)
                self.open[id] = Pending(file: file, handle: try FileHandle(forWritingTo: file))
                call.resolve(["id": id])
            } catch {
                try? FileManager.default.removeItem(at: folder)
                call.reject(error.localizedDescription, "not_saved")
            }
        }
    }

    @objc func append(_ call: CAPPluginCall) {
        let id = call.getString("id") ?? ""
        let chunk = call.getString("data") ?? ""
        io.async {
            guard let pending = self.open[id] else { return call.reject("Unknown download id", "not_found") }
            guard let bytes = Data(base64Encoded: chunk) else {
                self.drop(id)
                return call.reject("Chunk is not valid base64", "bad_request")
            }
            guard pending.written + bytes.count <= Self.maxBytes else {
                self.drop(id)
                return self.tooLarge(call)
            }
            do {
                try pending.handle.write(contentsOf: bytes)
                pending.written += bytes.count
                call.resolve(["written": pending.written])
            } catch {
                self.drop(id)
                call.reject(error.localizedDescription, "not_saved")
            }
        }
    }

    @objc func finish(_ call: CAPPluginCall) {
        let id = call.getString("id") ?? ""
        io.async {
            guard let pending = self.open.removeValue(forKey: id) else { return call.reject("Unknown download id", "not_found") }
            do {
                try pending.handle.close()
            } catch {
                self.remove(pending)
                return call.reject(error.localizedDescription, "not_saved")
            }
            self.asking += 1
            let name = pending.file.lastPathComponent
            let forPhotos = Self.photosTakes(pending.file)
            DispatchQueue.main.async {
                self.sheet.save(pending.file, forPhotos: forPhotos, over: self.bridge?.viewController) { outcome in
                    self.io.async {
                        self.asking -= 1
                        self.remove(pending)
                    }
                    switch outcome {
                    case .saved(let savedName, let place):
                        call.resolve(["name": savedName ?? name, "size": pending.written, "to": place])
                    case .cancelled:
                        call.resolve(["name": name, "cancelled": true])
                    case .failed(let message, let code):
                        call.reject(message, code)
                    }
                }
            }
        }
    }

    @objc func abort(_ call: CAPPluginCall) {
        let id = call.getString("id") ?? ""
        io.async {
            self.drop(id)
            call.resolve(["ok": true])
        }
    }

    private func tooLarge(_ call: CAPPluginCall) {
        call.reject("File exceeds \(Self.maxBytes) bytes", "too_large")
    }

    private func drop(_ id: String) {
        guard let pending = open.removeValue(forKey: id) else { return }
        try? pending.handle.close()
        remove(pending)
    }

    private func remove(_ pending: Pending) {
        try? FileManager.default.removeItem(at: pending.file.deletingLastPathComponent())
    }

    /// Whether Photos would take the file. An SVG or a WebM has an image or video type and is still refused there.
    private static func photosTakes(_ file: URL) -> Bool {
        guard let type = UTType(filenameExtension: file.pathExtension) else { return false }
        if type.conforms(to: .image) {
            guard let source = CGImageSourceCreateWithURL(file as CFURL, nil) else { return false }
            return CGImageSourceGetCount(source) > 0
        }
        return type.conforms(to: .movie) && UIVideoAtPathIsCompatibleWithSavedPhotosAlbum(file.path)
    }
}

/// The system sheet that takes the file: the share sheet for what Photos can hold (it offers Files as well), the Files
/// picker for the rest. One at a time, the next one waits. Main thread only.
private final class SaveSheet: NSObject, UIDocumentPickerDelegate, UIAdaptivePresentationControllerDelegate {
    enum Outcome {
        case saved(name: String?, to: String)
        case cancelled
        case failed(message: String, code: String)
    }

    private struct Job {
        let file: URL
        let forPhotos: Bool
        weak var page: UIViewController?
        let done: (Outcome) -> Void
    }

    private var waiting: [Job] = []
    private var current: Job?
    /// The sheet of `current`. A sheet can report twice (picked, then dismissed): the second must not answer for the next job.
    private var shown: UIViewController?

    func save(_ file: URL, forPhotos: Bool, over page: UIViewController?, done: @escaping (Outcome) -> Void) {
        waiting.append(Job(file: file, forPhotos: forPhotos, page: page, done: done))
        next()
    }

    func dropWaiting() {
        let dropped = waiting
        waiting = []
        dropped.forEach { $0.done(.cancelled) }
    }

    private func next() {
        guard current == nil, !waiting.isEmpty else { return }
        let job = waiting.removeFirst()
        current = job
        let sheet = job.forPhotos ? shareSheet(job.file) : filesPicker(job.file)
        shown = sheet
        present(sheet, over: job.page, tries: 20)
    }

    private func settle(_ sheet: UIViewController?, _ outcome: Outcome) {
        guard let job = current, let sheet, sheet === shown else { return }
        current = nil
        shown = nil
        job.done(outcome)
        next()
    }

    private func present(_ sheet: UIViewController, over page: UIViewController?, tries: Int) {
        let failed = { self.settle(sheet, .failed(message: "Could not open the save sheet", code: "not_saved")) }
        guard var top = page else { return failed() }
        while let above = top.presentedViewController, !above.isBeingDismissed { top = above }
        // The sheet before this one is still sliding away
        if top.presentedViewController != nil {
            guard tries > 0 else { return failed() }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { self.present(sheet, over: page, tries: tries - 1) }
            return
        }
        // iPad shows the share sheet as a popover, which needs somewhere to point at
        sheet.popoverPresentationController?.sourceView = top.view
        sheet.popoverPresentationController?.sourceRect = CGRect(x: top.view.bounds.midX, y: top.view.bounds.midY, width: 0, height: 0)
        sheet.popoverPresentationController?.permittedArrowDirections = []
        // Swiping the picker away does not always reach its own delegate. The share sheet always reports.
        if sheet is UIDocumentPickerViewController { sheet.presentationController?.delegate = self }
        top.present(sheet, animated: true)
        // UIKit may put the sheet up only after this returns, and it does not report a refusal
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) {
            if sheet.presentingViewController == nil { failed() }
        }
    }

    // MARK: Files

    private func filesPicker(_ file: URL) -> UIViewController {
        let picker = UIDocumentPickerViewController(forExporting: [file], asCopy: true)
        picker.delegate = self
        return picker
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard let saved = urls.first else { return settle(controller, .cancelled) }
        // When the name was taken, the picker can answer with the folder instead of the file
        settle(controller, .saved(name: saved.hasDirectoryPath ? nil : saved.lastPathComponent, to: "files"))
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { settle(controller, .cancelled) }

    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        settle(presentationController.presentedViewController, .cancelled)
    }

    // MARK: Photos

    private func shareSheet(_ file: URL) -> UIViewController {
        // The file itself, not a UIImage: that would be encoded again
        let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        sheet.completionWithItemsHandler = { [weak self, weak sheet] activity, completed, _, error in
            guard let self else { return }
            if activity == .saveToCameraRoll, [.denied, .restricted].contains(PHPhotoLibrary.authorizationStatus(for: .addOnly)) {
                self.settle(sheet, .failed(message: "No access to Photos", code: "photos_denied"))
            } else if let error {
                self.settle(sheet, .failed(message: error.localizedDescription, code: "not_saved"))
            } else if completed {
                self.settle(sheet, .saved(name: nil, to: Self.place(activity)))
            } else {
                self.settle(sheet, .cancelled)
            }
        }
        return sheet
    }

    private static func place(_ activity: UIActivity.ActivityType?) -> String {
        switch activity?.rawValue {
        case UIActivity.ActivityType.saveToCameraRoll.rawValue: return "photos"
        case "com.apple.DocumentManagerUICore.SaveToFiles": return "files"
        default: return "shared"
        }
    }
}
