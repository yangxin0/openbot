// The few OpenBot API calls the app, the share extension and Shortcuts make
// themselves (everything else happens in the web app).

import Foundation

enum APIError: LocalizedError {
    case signedOut
    case server(String)

    var errorDescription: String? {
        switch self {
        case .signedOut: return "Open OpenBot and sign in first."
        case let .server(message): return message
        }
    }
}

struct OpenBotAPI {
    let server: String
    let token: String?

    /// The current server with its saved session.
    static var current: OpenBotAPI? {
        guard let p = ProfileStore.shared.current else { return nil }
        return OpenBotAPI(server: p.url, token: SessionKeychain.token(server: p.url))
    }

    private func call(_ method: String, _ path: String, json: [String: Any]? = nil) async throws -> Data {
        guard let url = URL(string: server + path) else { throw APIError.server("That is not a server address.") }
        var req = URLRequest(url: url, timeoutInterval: 20)
        req.httpMethod = method
        if let token { req.setValue("openbot_session=\(token)", forHTTPHeaderField: "Cookie") }
        if let json {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: json)
        }
        let (data, response) = try await URLSession.shared.data(for: req)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status == 401 { throw APIError.signedOut }
        if !(200 ..< 300).contains(status) {
            let message = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
            throw APIError.server(message ?? "The server answered \(status).")
        }
        return data
    }

    /// Is an OpenBot server answering at this address?
    static func check(_ server: String) async -> Bool {
        guard let url = URL(string: server + "/healthz") else { return false }
        guard let (data, _) = try? await URLSession.shared.data(from: url),
              let body = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { return false }
        return body["ok"] as? Bool == true
    }

    /// Whether the admin set up push to the iOS app.
    func iosPush() async -> Bool {
        guard let data = try? await call("GET", "/api/config"),
              let body = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let native = body["nativePush"] as? [String: Any]
        else { return false }
        return native["ios"] as? Bool == true
    }

    func bots() async throws -> [BotSummary] {
        let data = try await call("GET", "/api/bots")
        return try JSONDecoder().decode([BotSummary].self, from: data)
    }

    /// Sends a message to a bot, as if typed in its chat.
    func send(botId: String, text: String) async throws {
        _ = try await call("POST", "/api/bots/\(botId)/inbox", json: ["text": text, "timezone": TimeZone.current.identifier])
    }

    func registerPush(token: String, label: String) async throws {
        _ = try await call("POST", "/api/push-subscriptions", json: ["platform": "ios", "token": token, "label": label])
    }

    /// Answers an approval from a notification.
    func decide(approvalId: String, allow: Bool) async throws {
        _ = try await call("PATCH", "/api/approvals/\(approvalId)", json: ["decision": allow ? "allow" : "deny"])
    }
}
