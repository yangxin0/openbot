// The server picker, the web app, and the lock screen.

import LocalAuthentication
import SwiftUI
import WebKit

struct ServerPicker: View {
    @EnvironmentObject private var state: AppState
    @State private var address = ""
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("bots.example.com", text: $address)
                        .keyboardType(.URL)
                        .textContentType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .onSubmit { connect() }
                } header: {
                    Text("Server address")
                } footer: {
                    Text("OpenBot runs on a server you or your team host. You sign in on the next screen.")
                }
                if let error {
                    Text(error).foregroundStyle(.red)
                }
                Button(busy ? "Connecting…" : "Connect") { connect() }
                    .disabled(busy || address.isEmpty)
                let known = ProfileStore.shared.profiles
                if !known.isEmpty {
                    Section("Your servers") {
                        ForEach(known) { p in
                            Button(p.name) {
                                ProfileStore.shared.use(p.url)
                                state.profile = p
                            }
                        }
                    }
                }
            }
            .navigationTitle("OpenBot")
        }
    }

    private func connect() {
        busy = true
        error = nil
        Task {
            error = await state.connect(address)
            busy = false
        }
    }
}

/// The server's web app. Only that server's pages open here; other links open in Safari.
struct WebScreen: UIViewRepresentable {
    let profile: ServerProfile
    @EnvironmentObject private var state: AppState

    func makeCoordinator() -> Coordinator { Coordinator(profile: profile) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = WKWebsiteDataStore(forIdentifier: profile.storeId)
        // The web app finds this bridge and reports your bots (for the share sheet and Shortcuts).
        let lock = UserDefaults.standard.bool(forKey: "requireBiometrics") ? "true" : "false"
        let bridge = """
        (function () {
          var post = function (m) { window.webkit.messageHandlers.openbot.postMessage(m); };
          window.openbotApp = {
            platform: "ios",
            requireBiometrics: \(lock),
            setBots: function (bots) { post({ type: "bots", bots: bots }); },
            setRequireBiometrics: function (on) { post({ type: "lock", on: !!on }); },
            chooseServer: function () { post({ type: "chooseServer" }); }
          };
        })();
        """
        config.userContentController.addUserScript(WKUserScript(source: bridge, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        config.userContentController.add(context.coordinator, name: "openbot")
        let web = WKWebView(frame: .zero, configuration: config)
        // The page never moves as a whole (its panes scroll): no slide for the keyboard, no bounce, no insets
        // added for the notch or the home bar (the page knows them); behind it, the page's own ground.
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.scrollView.bounces = false
        web.isOpaque = false
        web.backgroundColor = .clear
        web.scrollView.backgroundColor = .clear
        context.coordinator.keepInPlace(web)
        web.navigationDelegate = context.coordinator
        web.uiDelegate = context.coordinator
        web.allowsBackForwardNavigationGestures = true
        config.websiteDataStore.httpCookieStore.add(context.coordinator)
        let route = state.pendingRoute.map { "#/\($0)" } ?? ""
        state.pendingRoute = nil
        if let url = URL(string: "\(profile.url)/\(route)") { web.load(URLRequest(url: url)) }
        return web
    }

    func updateUIView(_ web: WKWebView, context _: Context) {
        guard let route = state.pendingRoute else { return }
        DispatchQueue.main.async { state.pendingRoute = nil }
        let literal = (try? String(data: JSONEncoder().encode("#/\(route)"), encoding: .utf8)) ?? "\"#/\""
        web.evaluateJavaScript("location.hash = \(literal)")
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, WKHTTPCookieStoreObserver {
        let profile: ServerProfile
        private var lastToken: String?

        private var pinned: NSKeyValueObservation?

        init(profile: ServerProfile) { self.profile = profile }

        /// The WebView slid its page up for the keyboard (the top row went out of sight, and the app was left in
        /// the top half of the screen): it stays at the top. The page fits itself to what the keyboard leaves
        /// (viewport.ts, PLAN 159a).
        func keepInPlace(_ web: WKWebView) {
            pinned = web.scrollView.observe(\.contentOffset, options: [.new]) { scroll, _ in
                if scroll.contentOffset != .zero { scroll.contentOffset = .zero }
            }
        }

        private func sameServer(_ url: URL?) -> Bool {
            guard let url, let host = url.host else { return false }
            let port = url.port.map { ":\($0)" } ?? ""
            return "\(url.scheme ?? "")://\(host)\(port)" == profile.url
        }

        func webView(_: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            if sameServer(action.request.url) || action.request.url?.scheme == "about" { return .allow }
            if let url = action.request.url { await UIApplication.shared.open(url) }
            return .cancel
        }

        func webView(_: WKWebView, createWebViewWith _: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures _: WKWindowFeatures) -> WKWebView? {
            if let url = action.request.url { UIApplication.shared.open(url) }
            return nil
        }

        func userContentController(_: WKUserContentController, didReceive message: WKScriptMessage) {
            guard let body = message.body as? [String: Any] else { return }
            switch body["type"] as? String {
            case "lock":
                UserDefaults.standard.set(body["on"] as? Bool == true, forKey: "requireBiometrics")
                return
            case "chooseServer":
                Task { @MainActor in
                    ProfileStore.shared.clearCurrent()
                    AppState.shared.profile = nil
                }
                return
            default:
                break
            }
            guard body["type"] as? String == "bots", let list = body["bots"] as? [[String: Any]] else { return }
            let bots = list.compactMap { b -> BotSummary? in
                guard let id = b["id"] as? String, let name = b["name"] as? String else { return nil }
                return BotSummary(id: id, name: name)
            }
            BotCache.save(bots, server: profile.url)
        }

        /// The session cookie, kept for the share extension and Shortcuts; a new sign-in registers for push.
        func cookiesDidChange(in store: WKHTTPCookieStore) {
            store.getAllCookies { cookies in
                let host = URL(string: self.profile.url)?.host
                let token = cookies.first { $0.name == "openbot_session" && $0.domain.hasSuffix(host ?? "-") }?.value
                guard token != self.lastToken else { return }
                self.lastToken = token
                if let token {
                    SessionKeychain.save(token, server: self.profile.url)
                    Task { await PushRegistration.request(for: self.profile) }
                } else {
                    SessionKeychain.delete(server: self.profile.url)
                }
            }
        }
    }
}

struct LockView: View {
    @EnvironmentObject private var state: AppState
    @State private var error: String?

    var body: some View {
        VStack(spacing: 16) {
            Image(systemName: "lock.fill").font(.largeTitle)
            Text("OpenBot is locked").font(.headline)
            if let error { Text(error).foregroundStyle(.secondary).font(.footnote) }
            Button("Unlock") { unlock() }.buttonStyle(.borderedProminent)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(.regularMaterial)
        .onAppear { unlock() }
    }

    private func unlock() {
        let context = LAContext()
        var problem: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &problem) else {
            // No passcode or Face ID set up: nothing to unlock with.
            state.locked = false
            return
        }
        context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "Unlock OpenBot") { ok, err in
            DispatchQueue.main.async {
                if ok { state.locked = false } else { error = err?.localizedDescription }
            }
        }
    }
}
