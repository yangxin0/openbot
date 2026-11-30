// Push notifications through APNs (when the server's admin set them up), and
// "Ask a bot" for Siri and Shortcuts.

import AppIntents
import UIKit
import UserNotifications

enum PushRegistration {
    /// After signing in: asks for permission and registers, if the server can send to the iOS app.
    static func request(for profile: ServerProfile) async {
        let api = OpenBotAPI(server: profile.url, token: SessionKeychain.token(server: profile.url))
        guard api.token != nil, await api.iosPush() else { return }
        let granted = (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])) ?? false
        guard granted else { return }
        await MainActor.run { UIApplication.shared.registerForRemoteNotifications() }
    }

    /// The device token goes to the current server.
    static func upload(token: String) async {
        guard let api = OpenBotAPI.current, api.token != nil else { return }
        let label = await MainActor.run { UIDevice.current.name }
        try? await api.registerPush(token: token, label: label)
    }
}

struct BotEntity: AppEntity {
    static var typeDisplayRepresentation: TypeDisplayRepresentation = "Bot"
    static var defaultQuery = BotQuery()

    let id: String
    let name: String

    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(name)") }
}

struct BotQuery: EntityQuery {
    private func all() -> [BotEntity] {
        guard let server = ProfileStore.shared.current?.url else { return [] }
        return BotCache.bots(server: server).map { BotEntity(id: $0.id, name: $0.name) }
    }

    func entities(for identifiers: [String]) async throws -> [BotEntity] {
        all().filter { identifiers.contains($0.id) }
    }

    func suggestedEntities() async throws -> [BotEntity] { all() }
}

/// Sends a message to one of your bots without opening the app.
struct AskBotIntent: AppIntent {
    static var title: LocalizedStringResource = "Ask a bot"
    static var description = IntentDescription("Send a message to one of your OpenBot bots.")

    @Parameter(title: "Bot") var bot: BotEntity
    @Parameter(title: "Message") var message: String

    func perform() async throws -> some IntentResult & ProvidesDialog {
        guard let api = OpenBotAPI.current, api.token != nil else { throw APIError.signedOut }
        try await api.send(botId: bot.id, text: message)
        return .result(dialog: "Sent to \(bot.name).")
    }
}

struct OpenBotShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: AskBotIntent(),
            phrases: ["Ask \(.applicationName)", "Ask \(\.$bot) in \(.applicationName)"],
            shortTitle: "Ask a bot",
            systemImageName: "bubble.left.and.text.bubble.right"
        )
    }
}
