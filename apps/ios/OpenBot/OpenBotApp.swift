// OpenBot for iPhone and iPad: your OpenBot server's web app (its phone
// layout) in a native shell with push notifications, the share sheet, Face ID
// and Shortcuts.

import SwiftUI
import UserNotifications

@MainActor
final class AppState: ObservableObject {
    static let shared = AppState()

    @Published var profile: ServerProfile? = ProfileStore.shared.current
    /// A page of the web app to open (from a link, a notification or a shortcut).
    @Published var pendingRoute: String?
    @Published var locked = false

    private var wentToBackground: Date?

    init() {
        // Settings app: "Choose another server" shows the picker once.
        if UserDefaults.standard.bool(forKey: "chooseServer") {
            UserDefaults.standard.set(false, forKey: "chooseServer")
            ProfileStore.shared.clearCurrent()
            profile = nil
        }
        // A server given at launch (-OpenBotServer https://…), for tests and managed setups.
        if let given = UserDefaults.standard.string(forKey: "OpenBotServer"), let origin = ProfileStore.normalize(given) {
            profile = ProfileStore.shared.add(origin)
        }
        locked = requireUnlock
    }

    var requireUnlock: Bool { UserDefaults.standard.bool(forKey: "requireBiometrics") }

    /// Checks the address and opens that server.
    func connect(_ raw: String) async -> String? {
        guard let origin = ProfileStore.normalize(raw) else { return "That is not a server address." }
        guard await OpenBotAPI.check(origin) else { return "No OpenBot server answers at \(origin)." }
        profile = ProfileStore.shared.add(origin)
        return nil
    }

    /// openbot://bots/abc opens #/bots/abc.
    func open(_ url: URL) {
        guard url.scheme == "openbot" else { return }
        var route = (url.host ?? "") + url.path
        if let q = url.query { route += "?\(q)" }
        pendingRoute = route
    }

    func phaseChanged(_ phase: ScenePhase) {
        switch phase {
        case .background:
            wentToBackground = Date()
        case .active:
            // Locked again after a minute away.
            if requireUnlock, let since = wentToBackground, Date().timeIntervalSince(since) > 60 { locked = true }
            wentToBackground = nil
        default:
            break
        }
    }
}

@main
struct OpenBotApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @StateObject private var state = AppState.shared
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            ZStack {
                if let profile = state.profile {
                    // The whole screen, also under the keyboard: the page fits itself to what the notch, the home bar
                    // and the keyboard leave (viewport.ts); a WebView made smaller for the keyboard left the app in
                    // the top half of the screen after it (PLAN 159a).
                    WebScreen(profile: profile).id(profile.url).ignoresSafeArea()
                } else {
                    ServerPicker()
                }
                if state.locked { LockView() }
            }
            .environmentObject(state)
            .onOpenURL { state.open($0) }
        }
        .onChange(of: phase) { _, newPhase in state.phaseChanged(newPhase) }
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions _: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        let allow = UNNotificationAction(identifier: "ALLOW", title: "Allow", options: [.authenticationRequired])
        let deny = UNNotificationAction(identifier: "DENY", title: "Deny", options: [.destructive])
        center.setNotificationCategories([UNNotificationCategory(identifier: "APPROVAL", actions: [allow, deny], intentIdentifiers: [])])
        return true
    }

    func application(_: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        let token = deviceToken.map { String(format: "%02x", $0) }.joined()
        Task { await PushRegistration.upload(token: token) }
    }

    func application(_: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        print("Push registration failed: \(error.localizedDescription)")
    }

    // In front, the web app shows what happened; still show approvals as a banner.
    func userNotificationCenter(_: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        notification.request.content.categoryIdentifier == "APPROVAL" ? [.banner, .sound] : []
    }

    func userNotificationCenter(_: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let info = response.notification.request.content.userInfo
        if let approvalId = info["approvalId"] as? String, ["ALLOW", "DENY"].contains(response.actionIdentifier) {
            try? await OpenBotAPI.current?.decide(approvalId: approvalId, allow: response.actionIdentifier == "ALLOW")
            return
        }
        if let url = info["url"] as? String {
            let route = url.replacingOccurrences(of: "#/", with: "")
            await MainActor.run { AppState.shared.pendingRoute = route }
        }
    }
}
