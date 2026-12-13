// Ask a bot (PLAN 160h4, the canvas's "Sharing, dictation and shortcuts on a phone"), the old iPhone app's action
// kept: in Shortcuts and Siri, a bot of yours and a message, sent without opening OpenBot ("Sent to Writer."). The
// app publishes your bots and its current server (src/shortcuts.ts); the session is the one the app keeps in its
// keychain (servers.ts, expo-secure-store), read here as it wrote it. Its answer is read in the chat, or comes as a
// notification.

import AppIntents
internal import ExpoAppIntents
import Foundation
import Security

struct BotEntity: AppEntity {
  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Bot"
  static let defaultQuery = BotQuery()

  var id: String
  var name: String

  var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(name)") }

  init(record: AppIntentEntityRecord) {
    self.id = record.id
    self.name = record.title
  }
}

/// Your bots on the current server, as the app last published them.
struct BotQuery: EntityStringQuery {
  func entities(for identifiers: [String]) async throws -> [BotEntity] {
    try await AppIntentEntityStore.shared.entities(ofKind: "bot", matching: identifiers).map(BotEntity.init(record:))
  }

  func suggestedEntities() async throws -> [BotEntity] {
    try await AppIntentEntityStore.shared.entities(ofKind: "bot").map(BotEntity.init(record:))
  }

  func entities(matching string: String) async throws -> [BotEntity] {
    let wanted = string.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: .current)
    return try await suggestedEntities().filter {
      $0.name.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: .current).contains(wanted)
    }
  }
}

enum AskError: Error, CustomLocalizedStringResourceConvertible {
  case signedOut
  case unreachable
  case refused(String)

  var localizedStringResource: LocalizedStringResource {
    switch self {
    case .signedOut: return "Open OpenBot and sign in first."
    case .unreachable: return "OpenBot cannot reach your server now."
    case let .refused(why): return "\(why)"
    }
  }
}

/// The session the app keeps for a server (servers.ts's sessionKey, in expo-secure-store's "app:no-auth" service).
private func session(of origin: String) -> String? {
  let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-")
  let key = "session." + String(origin.unicodeScalars.map { allowed.contains($0) ? Character($0) : "_" })
  let account = Data(key.utf8)
  let query: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: "app:no-auth",
    kSecAttrGeneric as String: account,
    kSecAttrAccount as String: account,
    kSecMatchLimit as String: kSecMatchLimitOne,
    kSecReturnData as String: kCFBooleanTrue as Any,
  ]
  var item: CFTypeRef?
  guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }
  return String(data: data, encoding: .utf8)
}

struct AskBotIntent: AppIntent {
  static let title: LocalizedStringResource = "Ask a bot"
  static let description = IntentDescription("Send a message to one of your OpenBot bots.")
  static let openAppWhenRun: Bool = false

  @Parameter(title: "Bot", requestValueDialog: "Which bot?")
  var bot: BotEntity

  @Parameter(title: "Message", requestValueDialog: "What should it do?")
  var message: String

  static var parameterSummary: some ParameterSummary {
    Summary("Ask \(\.$bot) \(\.$message)")
  }

  func perform() async throws -> some IntentResult & ProvidesDialog {
    guard let origin = try await AppIntentEntityStore.shared.entities(ofKind: "server").first?.id,
      let token = session(of: origin),
      let url = URL(string: "\(origin)/api/bots/\(bot.id)/inbox")
    else { throw AskError.signedOut }
    var request = URLRequest(url: url, timeoutInterval: 20)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "content-type")
    request.setValue("openbot_session=\(token)", forHTTPHeaderField: "cookie")
    request.httpBody = try JSONSerialization.data(withJSONObject: ["text": message, "timezone": TimeZone.current.identifier])
    let answer: (Data, URLResponse)
    do {
      answer = try await URLSession.shared.data(for: request)
    } catch {
      throw AskError.unreachable
    }
    let status = (answer.1 as? HTTPURLResponse)?.statusCode ?? 0
    if status == 401 { throw AskError.signedOut }
    guard (200..<300).contains(status) else {
      let said = (try? JSONSerialization.jsonObject(with: answer.0) as? [String: Any])?["error"] as? String
      throw AskError.refused(said ?? "Your server answered \(status).")
    }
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
