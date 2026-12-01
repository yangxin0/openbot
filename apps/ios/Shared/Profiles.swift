// The OpenBot servers this app knows, the session for each (shared with the
// share extension and Shortcuts through the app group and the keychain), and
// the bots last seen (for the share sheet and "Ask a bot").

import Foundation
import Security

struct ServerProfile: Codable, Identifiable, Equatable {
    /// The server's origin, like https://bots.example.com.
    var url: String
    var name: String
    /// Each server keeps its own cookies in its own website data store.
    var storeId: UUID
    var id: String { url }
}

struct BotSummary: Codable, Identifiable, Hashable {
    let id: String
    let name: String
}

enum SharedDefaults {
    /// The App Group shared with the share extension (a build setting: names are unique across teams).
    static let group = (Bundle.main.object(forInfoDictionaryKey: "OpenBotAppGroup") as? String) ?? "group.dev.openbot"
    /// The app group's defaults; the app's own when the group is not available (unsigned builds).
    static let store = UserDefaults(suiteName: group) ?? .standard
}

final class ProfileStore {
    static let shared = ProfileStore()

    private struct Saved: Codable {
        var current: String?
        var profiles: [ServerProfile]
    }

    private let key = "profiles.v1"
    private var saved: Saved

    init() {
        if let data = SharedDefaults.store.data(forKey: key), let s = try? JSONDecoder().decode(Saved.self, from: data) {
            saved = s
        } else {
            saved = Saved(current: nil, profiles: [])
        }
    }

    var profiles: [ServerProfile] { saved.profiles }
    var current: ServerProfile? { saved.profiles.first { $0.url == saved.current } }

    /// Adds a server (or finds it) and makes it the current one.
    @discardableResult
    func add(_ origin: String) -> ServerProfile {
        if let known = saved.profiles.first(where: { $0.url == origin }) {
            saved.current = known.url
            save()
            return known
        }
        let profile = ServerProfile(url: origin, name: URL(string: origin)?.host ?? origin, storeId: UUID())
        saved.profiles.append(profile)
        saved.current = origin
        save()
        return profile
    }

    func use(_ url: String) {
        guard saved.profiles.contains(where: { $0.url == url }) else { return }
        saved.current = url
        save()
    }

    func clearCurrent() {
        saved.current = nil
        save()
    }

    private func save() {
        if let data = try? JSONEncoder().encode(saved) { SharedDefaults.store.set(data, forKey: key) }
    }

    /// A server address as typed: https unless http is given; only the origin is kept.
    static func normalize(_ raw: String) -> String? {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return nil }
        let withScheme = text.contains("://") ? text : "https://\(text)"
        guard let comps = URLComponents(string: withScheme), let scheme = comps.scheme?.lowercased(),
              scheme == "https" || scheme == "http", let host = comps.host, !host.isEmpty, comps.user == nil
        else { return nil }
        let port = comps.port.map { ":\($0)" } ?? ""
        return "\(scheme)://\(host.lowercased())\(port)"
    }
}

/// The bots of each server, as the web app last reported them.
enum BotCache {
    static func save(_ bots: [BotSummary], server: String) {
        if let data = try? JSONEncoder().encode(bots) { SharedDefaults.store.set(data, forKey: "bots.\(server)") }
    }

    static func bots(server: String) -> [BotSummary] {
        guard let data = SharedDefaults.store.data(forKey: "bots.\(server)") else { return [] }
        return (try? JSONDecoder().decode([BotSummary].self, from: data)) ?? []
    }
}

/// The session token of each server, in the keychain shared by the app and its extension.
enum SessionKeychain {
    /// "$(AppIdentifierPrefix)dev.openbot.shared", filled in at build time.
    private static var group: String? { Bundle.main.object(forInfoDictionaryKey: "OpenBotKeychainGroup") as? String }

    private static func query(_ server: String, group: String?) -> [String: Any] {
        var q: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "dev.openbot.session",
            kSecAttrAccount as String: server,
        ]
        if let group, !group.hasPrefix("$(") { q[kSecAttrAccessGroup as String] = group }
        return q
    }

    static func save(_ token: String, server: String) {
        for g in [group, nil] {
            SecItemDelete(query(server, group: g) as CFDictionary)
            var item = query(server, group: g)
            item[kSecValueData as String] = Data(token.utf8)
            item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
            // Without the shared group (an unsigned build), keep it for the app alone.
            if SecItemAdd(item as CFDictionary, nil) != errSecMissingEntitlement { return }
        }
    }

    static func token(server: String) -> String? {
        for g in [group, nil] {
            var q = query(server, group: g)
            q[kSecReturnData as String] = true
            q[kSecMatchLimit as String] = kSecMatchLimitOne
            var out: CFTypeRef?
            if SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data {
                return String(data: data, encoding: .utf8)
            }
        }
        return nil
    }

    static func delete(server: String) {
        for g in [group, nil] { SecItemDelete(query(server, group: g) as CFDictionary) }
    }
}
