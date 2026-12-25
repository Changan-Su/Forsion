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
        var length = 0
        var seen = 0
        var total = 0
        for item in items {
            if let caption = (item.attributedTitle ?? item.attributedContentText)?.string, captions.count < ShareInbox.maxFiles { captions.append(ShareInbox.clip(caption)) }
            for provider in item.attachments ?? [] {
                if Task.isCancelled { return share }
                if let text = await Self.text(of: provider) {
                    // Past the cap the rest would be cut off anyway; it is not held in memory until then.
                    if !text.isEmpty, length < ShareInbox.maxText, !texts.contains(text) {
                        texts.append(text)
                        length += text.utf16.count
                    }
                    continue
                }
                seen += 1
                // Past the cap nothing is asked of the other app; those are still named as not added.
                var copied = Copied()
                if seen <= ShareInbox.maxFiles {
                    copied = await copy(provider, as: String(share.documents.count), budget: min(ShareInbox.maxFileBytes, ShareInbox.maxTotalBytes - total))
                }
                if let doc = copied.document {
                    share.documents.append(doc)
                    total += doc.size
                } else if share.skipped.count < ShareInbox.maxReported {
                    share.skipped.append(copied.name ?? provider.suggestedName ?? "file")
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

    /// The document, or only its name when it was not taken: Files gives no `suggestedName`, so the name is known once the
    /// file is there.
    private struct Copied {
        var document: ShareInbox.Document?
        var name: String?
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

    private func copy(_ provider: NSItemProvider, as file: String, budget: Int) async -> Copied {
        let target = draft.place(file)
        let types = provider.registeredTypeIdentifiers.compactMap { UTType($0) }
        guard let type = types.first(where: { !$0.conforms(to: .url) && !$0.conforms(to: .directory) && !$0.conforms(to: .livePhoto) }) else {
            // Only the file's address: the document itself has to be opened under the access that came with it.
            guard let source = await Self.load(URL.self, from: provider), source.isFileURL else { return Copied() }
            let scoped = source.startAccessingSecurityScopedResource()
            defer { if scoped { source.stopAccessingSecurityScopedResource() } }
            return Self.store(source, at: target, as: file, type: nil, budget: budget)
        }
        return await withCheckedContinuation { done in
            // The file the system hands over is gone when this handler returns.
            provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { source, _ in
                done.resume(returning: source.map { Self.store($0, at: target, as: file, type: type, budget: budget) } ?? Copied())
            }
        }
    }

    private static func store(_ source: URL, at target: URL, as file: String, type: UTType?, budget: Int) -> Copied {
        let name = source.lastPathComponent
        guard let values = try? source.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey]),
              values.isRegularFile == true, let size = values.fileSize, size <= budget,
              (try? FileManager.default.copyItem(at: source, to: target)) != nil else { return Copied(name: name) }
        let mime = type?.preferredMIMEType ?? UTType(filenameExtension: source.pathExtension)?.preferredMIMEType
        return Copied(document: ShareInbox.Document(file: file, name: name, type: mime ?? "", size: size), name: name)
    }
}
