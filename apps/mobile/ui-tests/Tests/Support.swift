import XCTest

/// What the tests share: OpenBot (dev.openbot.app, installed fresh by run.ts), the test server, its
/// control (stop and start it), and pictures of each moment for comparing with the canvas's boards.
enum Phone {
    static let env = ProcessInfo.processInfo.environment
    static var server: String { env["OPENBOT_TEST_SERVER"] ?? "" }
    static var shots: String { env["OPENBOT_SHOTS"] ?? NSTemporaryDirectory() }

    static func app() -> XCUIApplication { XCUIApplication(bundleIdentifier: "dev.openbot.app") }

    /// Skips a test that has no server to talk to (run.ts gives one).
    static func needServer() throws {
        if server.isEmpty { throw XCTSkip("No test server (OPENBOT_TEST_SERVER); run apps/mobile/ui-tests/run.ts.") }
    }

    /// Tells run.ts to stop or start the OpenBot server ("stop", "start"); waits for its answer.
    static func control(_ what: String) {
        guard let base = env["OPENBOT_CONTROL"], let url = URL(string: "\(base)/\(what)") else { return }
        var req = URLRequest(url: url, timeoutInterval: 20)
        req.httpMethod = "POST"
        let done = XCTestExpectation(description: what)
        URLSession.shared.dataTask(with: req) { _, _, _ in done.fulfill() }.resume()
        _ = XCTWaiter.wait(for: [done], timeout: 25)
    }

    /// Waits for an element; when it does not come, a picture of the screen says what was there instead.
    static func waitFor(_ element: XCUIElement, _ seconds: TimeInterval, _ what: String, file: StaticString = #filePath, line: UInt = #line) {
        if element.waitForExistence(timeout: seconds) { return }
        save("failed-\(what.replacingOccurrences(of: " ", with: "-"))")
        XCTFail("\(what) did not come in \(Int(seconds)) s", file: file, line: line)
    }

    static func save(_ name: String) {
        let png = XCUIScreen.main.screenshot().pngRepresentation
        try? png.write(to: URL(fileURLWithPath: shots).appendingPathComponent("\(name).png"))
    }
}
