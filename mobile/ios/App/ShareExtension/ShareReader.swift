import Foundation
import UniformTypeIdentifiers

/// Turns what another app shares into one `ShareInbox.Share`. An extension is stopped at a fraction of an app's memory, so
/// documents go from file to file, one after the other, and are never read here.
struct ShareReader {
    let draft: ShareInbox.Draft

    func read(_ items: [NSExtensionItem]) async -> ShareInbox.Share {
        var share = ShareInbox.Share()
        var texts: [String] = []
        var captions: [String] = []
        var seen = 0
        var total = 0
        for item in items {
            if let caption = (item.attributedTitle ?? item.attributedContentText)?.string { captions.append(caption) }
            for provider in item.attachments ?? [] {
                if Task.isCancelled { return share }
                if let text = await Self.text(of: provider) {
                    if !text.isEmpty, !texts.contains(text) { texts.append(text) }
                    continue
                }
                seen += 1
                // Past the cap nothing is asked of the other app; those are still named as not added.
                if seen <= ShareInbox.maxFiles, let doc = await copy(provider, as: String(share.documents.count), budget: min(ShareInbox.maxFileBytes, ShareInbox.maxTotalBytes - total)) {
                    share.documents.append(doc)
                    total += doc.size
                } else if share.skipped.count < ShareInbox.maxReported {
                    share.skipped.append(provider.suggestedName ?? "file")
                }
            }
        }
        // A page shared from a browser: its address is an attachment, its title the item's text. Without any attachment
        // that text is all there is.
        let caption = captions.joined(separator: "\n")
        share.text = ShareInbox.clip(texts.isEmpty && seen == 0 ? caption : texts.joined(separator: "\n"))
        share.subject = share.text.isEmpty ? "" : ShareInbox.clip(caption)
        return share
    }

    /// nil = not text but a document. A link is text (its address); a text file is a document.
    private static func text(of provider: NSItemProvider) async -> String? {
        if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) { return nil }
        if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
            let url = await load(URL.self, from: provider)
            return url.map { $0.isFileURL ? "" : $0.absoluteString } ?? ""
        }
        guard provider.suggestedName == nil, provider.canLoadObject(ofClass: String.self) else { return nil }
        return await load(String.self, from: provider).map(ShareInbox.clip) ?? ""
    }

    private static func load<T: _ObjectiveCBridgeable>(_ type: T.Type, from provider: NSItemProvider) async -> T? where T._ObjectiveCType: NSItemProviderReading {
        await withCheckedContinuation { done in
            _ = provider.loadObject(ofClass: type) { value, _ in done.resume(returning: value) }
        }
    }

    private func copy(_ provider: NSItemProvider, as file: String, budget: Int) async -> ShareInbox.Document? {
        let types = provider.registeredTypeIdentifiers.compactMap { UTType($0) }
        guard budget > 0, let type = types.first(where: { !$0.conforms(to: .url) && !$0.conforms(to: .directory) && !$0.conforms(to: .livePhoto) }) else { return nil }
        let target = draft.place(file)
        return await withCheckedContinuation { done in
            // The file the system hands over is gone when this handler returns.
            provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { source, _ in
                guard let source,
                      let values = try? source.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey]),
                      values.isRegularFile == true, let size = values.fileSize, size <= budget,
                      (try? FileManager.default.copyItem(at: source, to: target)) != nil else { return done.resume(returning: nil) }
                let mime = type.preferredMIMEType ?? UTType(filenameExtension: source.pathExtension)?.preferredMIMEType
                done.resume(returning: ShareInbox.Document(file: file, name: source.lastPathComponent, type: mime ?? "", size: size))
            }
        }
    }
}
