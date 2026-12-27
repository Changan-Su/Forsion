import UIKit
import UniformTypeIdentifiers

/// Forsion in another app's share sheet. Copies what is shared into the App Group and says so: iOS offers an extension no
/// way to open its app, so the user does that, and the app then asks where the share goes (ShareInboxPlugin.swift).
@objc(ShareViewController)
final class ShareViewController: UIViewController {
    private let spinner = UIActivityIndicatorView(style: .large)
    private let symbol = UIImageView()
    private let heading = UILabel()
    private let detail = UILabel()
    private let button = UIButton(type: .system)
    private var work: Task<Void, Never>?

    override func viewDidLoad() {
        super.viewDidLoad()
        layout()
        work = Task { [weak self] in await self?.receive() }
    }

    private func receive() async {
        let items = (extensionContext?.inputItems ?? []).compactMap { $0 as? NSExtensionItem }
        let draft: ShareInbox.Draft
        do { draft = try ShareInbox.Draft() } catch { return show("share.failed", "share.failedDetail", "exclamationmark.triangle") }
        let share = await ShareReader(draft: draft).read(items)
        if Task.isCancelled { return draft.discard() }
        guard !share.isEmpty else {
            draft.discard()
            show("share.nothing", share.skipped.isEmpty ? "share.nothingDetail" : "share.skippedDetail", "exclamationmark.triangle")
            if !share.skipped.isEmpty { detail.text = [detail.text ?? "", share.skipped.prefix(5).joined(separator: ", ")].joined(separator: "\n") }
            return
        }
        do { try draft.commit(share) } catch {
            draft.discard()
            return show("share.failed", "share.failedDetail", "exclamationmark.triangle")
        }
        show("share.received", "share.receivedDetail", "checkmark.circle")
        UINotificationFeedbackGenerator().notificationOccurred(.success)
    }

    private func show(_ title: String, _ text: String, _ image: String) {
        spinner.stopAnimating()
        symbol.image = UIImage(systemName: image)
        symbol.isHidden = false
        heading.text = NSLocalizedString(title, comment: "")
        detail.text = NSLocalizedString(text, comment: "")
        detail.isHidden = false
        button.setTitle(NSLocalizedString("share.close", comment: ""), for: .normal)
        work = nil
        UIAccessibility.post(notification: .screenChanged, argument: heading)
    }

    @objc private func close() {
        if let work {
            work.cancel()
            extensionContext?.cancelRequest(withError: CocoaError(.userCancelled))
        } else {
            extensionContext?.completeRequest(returningItems: nil)
        }
    }

    private func layout() {
        view.backgroundColor = .systemBackground
        view.tintColor = .label
        spinner.startAnimating()
        symbol.isHidden = true
        symbol.preferredSymbolConfiguration = UIImage.SymbolConfiguration(textStyle: .largeTitle)
        heading.text = NSLocalizedString("share.saving", comment: "")
        heading.font = .preferredFont(forTextStyle: .headline)
        detail.font = .preferredFont(forTextStyle: .subheadline)
        detail.textColor = .secondaryLabel
        detail.isHidden = true
        for label in [heading, detail] {
            label.numberOfLines = 0
            label.textAlignment = .center
            label.adjustsFontForContentSizeCategory = true
        }
        button.setTitle(NSLocalizedString("share.cancel", comment: ""), for: .normal)
        button.titleLabel?.font = .preferredFont(forTextStyle: .headline)
        button.addTarget(self, action: #selector(close), for: .touchUpInside)
        let stack = UIStackView(arrangedSubviews: [spinner, symbol, heading, detail, button])
        stack.axis = .vertical
        stack.alignment = .center
        stack.spacing = 12
        stack.setCustomSpacing(24, after: detail)
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        let guide = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            stack.centerYAnchor.constraint(equalTo: guide.centerYAnchor),
            stack.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 32),
            stack.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -32),
            button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
            button.widthAnchor.constraint(greaterThanOrEqualToConstant: 120),
        ])
    }
}
