// "OpenBot" in the share sheet: send text or a link to one of your bots.

import SwiftUI
import UIKit
import UniformTypeIdentifiers

final class ShareViewController: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        Task {
            let text = await sharedText()
            let host = UIHostingController(rootView: ShareView(text: text, finish: { [weak self] in
                self?.extensionContext?.completeRequest(returningItems: nil)
            }))
            addChild(host)
            host.view.frame = view.bounds
            host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            view.addSubview(host.view)
            host.didMove(toParent: self)
        }
    }

    /// The shared text and links, one per line.
    private func sharedText() async -> String {
        var parts: [String] = []
        for item in extensionContext?.inputItems as? [NSExtensionItem] ?? [] {
            if let s = item.attributedContentText?.string, !s.isEmpty { parts.append(s) }
            for provider in item.attachments ?? [] {
                if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier),
                   let url = try? await provider.loadItem(forTypeIdentifier: UTType.url.identifier) as? URL {
                    parts.append(url.absoluteString)
                } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier),
                          let s = try? await provider.loadItem(forTypeIdentifier: UTType.plainText.identifier) as? String {
                    parts.append(s)
                }
            }
        }
        var seen = Set<String>()
        return parts.filter { seen.insert($0).inserted }.joined(separator: "\n")
    }
}

struct ShareView: View {
    @State var text: String
    let finish: () -> Void
    @State private var bots: [BotSummary] = []
    @State private var chosen: String?
    @State private var error: String?
    @State private var sending = false

    var body: some View {
        NavigationStack {
            Form {
                if ProfileStore.shared.current == nil {
                    Text("Open OpenBot and connect to your server first.")
                } else if bots.isEmpty {
                    Text("Open OpenBot once so it knows your bots.")
                } else {
                    Section("Bot") {
                        Picker("Bot", selection: $chosen) {
                            ForEach(bots) { Text($0.name).tag(Optional($0.id)) }
                        }
                        .pickerStyle(.inline)
                        .labelsHidden()
                    }
                    Section("Message") {
                        TextEditor(text: $text).frame(minHeight: 120)
                    }
                    if let error { Text(error).foregroundStyle(.red) }
                }
            }
            .navigationTitle("Send to a bot")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", action: finish) }
                ToolbarItem(placement: .confirmationAction) {
                    Button(sending ? "Sending…" : "Send", action: send).disabled(sending || chosen == nil || text.isEmpty)
                }
            }
        }
        .onAppear {
            guard let server = ProfileStore.shared.current?.url else { return }
            bots = BotCache.bots(server: server)
            chosen = bots.first?.id
        }
    }

    private func send() {
        guard let botId = chosen, let api = OpenBotAPI.current else { return }
        sending = true
        Task {
            do {
                try await api.send(botId: botId, text: text)
                finish()
            } catch {
                self.error = error.localizedDescription
                sending = false
            }
        }
    }
}
