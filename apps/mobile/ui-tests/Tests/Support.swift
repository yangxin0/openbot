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

    /// An element by its label or name, whatever kind the system made it (a link, a button, words).
    static func any(_ app: XCUIApplication, _ label: String) -> XCUIElement {
        app.descendants(matching: .any)[label].firstMatch
    }

    /// Signed in to the test server as alex, whatever screen the app opened on.
    static func signIn(_ app: XCUIApplication) {
        let address = app.textFields["Server address"]
        guard address.waitForExistence(timeout: 8) else { return }
        type(server, into: address)
        address.typeText("\n")
        let username = app.textFields["Username"]
        waitFor(username, 15, "the sign-in screen")
        type("alex", into: username)
        let password = app.secureTextFields["Password"]
        password.tap()
        password.typeText("password123\n")
        // The phone offers to keep the password (its own sheet over the app).
        let notNow = app.buttons["Not Now"]
        if notNow.waitForExistence(timeout: 4) { notNow.tap() }
    }

    /// A row of your bots, by the name its line begins with.
    static func row(_ app: XCUIApplication, _ name: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "\(name), ")).firstMatch
    }

    /// Types into a field and checks it holds that: keys typed while the app is still busy starting can be lost.
    static func type(_ text: String, into field: XCUIElement) {
        for _ in 0 ..< 3 {
            field.tap()
            field.clearText()
            field.typeText(text)
            if (field.value as? String) == text { return }
            sleep(1)
        }
        XCTFail("the field did not take \"\(text)\"")
    }

    /// The app's accessibility tree, beside the pictures: what a query could find.
    static func dump(_ app: XCUIApplication, _ name: String) {
        try? app.debugDescription.write(to: URL(fileURLWithPath: shots).appendingPathComponent("\(name).txt"), atomically: true, encoding: .utf8)
    }

    /// Opens a bot's chat from your bots: a tap while the list settles (the copy, then the server's) can be lost,
    /// so it is tried again until the chat's composer shows.
    static func open(_ app: XCUIApplication, _ name: String) {
        let row = row(app, name)
        waitFor(row, 20, "\(name) in your bots")
        let composer = app.textViews.matching(NSPredicate(format: "label BEGINSWITH %@", "Message \(name)")).firstMatch
        for _ in 0 ..< 3 {
            if row.exists { row.tap() }
            if composer.waitForExistence(timeout: 5) { return }
        }
        waitFor(composer, 1, "\(name)'s chat")
    }

    /// Opens You from your initial: a tap while your bots settle can be lost, as on a bot's row, so it is tried
    /// again until your account shows.
    static func openYou(_ app: XCUIApplication) {
        let account = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "alex, ")).firstMatch
        for _ in 0 ..< 3 {
            if app.buttons["You"].exists { app.buttons["You"].tap() }
            if account.waitForExistence(timeout: 5) { return }
        }
        waitFor(account, 1, "You")
    }

    static func save(_ name: String) {
        let png = XCUIScreen.main.screenshot().pngRepresentation
        try? png.write(to: URL(fileURLWithPath: shots).appendingPathComponent("\(name).png"))
    }
}
