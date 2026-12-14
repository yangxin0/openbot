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

    /// Asks run.ts something ("apns/sent": how many notifications its stand-in for Apple's push service got).
    static func ask(_ what: String) -> String {
        guard let base = env["OPENBOT_CONTROL"], let url = URL(string: "\(base)/\(what)") else { return "" }
        var answer = ""
        let done = XCTestExpectation(description: what)
        URLSession.shared.dataTask(with: URLRequest(url: url, timeoutInterval: 20)) { data, _, _ in
            answer = data.flatMap { String(data: $0, encoding: .utf8) } ?? ""
            done.fulfill()
        }.resume()
        _ = XCTWaiter.wait(for: [done], timeout: 25)
        return answer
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
        // The phone offers to keep the password (its own sheet over the app); on a busy Mac it came after 4 s.
        notNow(app, 12)
    }

    /// Says no to keeping the password, if the phone offers it within `seconds`: its sheet covers the app, and
    /// every tap meant for your bots then lands on it. Its button is there while the sheet still slides in, and a
    /// tap then is lost (the sheet stayed over your bots): tapped until the sheet has gone.
    static func notNow(_ app: XCUIApplication, _ seconds: TimeInterval, file: StaticString = #filePath, line: UInt = #line) {
        let notNow = app.buttons["Not Now"]
        guard notNow.waitForExistence(timeout: seconds) else { return }
        for _ in 0 ..< 5 {
            if notNow.isHittable { notNow.tap() }
            if notNow.waitForNonExistence(timeout: 2) { return }
        }
        XCTFail("the Save Password sheet stays", file: file, line: line)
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
            notNow(app, 0)
            // The tests' bots fill more than a screen: a row under the floating Search is scrolled up first, as a
            // tap there is the search's (Keeper and Courier went under it once more bots were seeded).
            let clear = app.frame.maxY - 170
            for _ in 0 ..< 6 where row.exists && row.frame.maxY > clear {
                app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.7))
                    .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45)))
                sleep(1)
            }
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
            notNow(app, 0)
            if app.buttons["You"].exists { app.buttons["You"].tap() }
            if account.waitForExistence(timeout: 5) { return }
        }
        waitFor(account, 1, "You")
    }

    static func save(_ name: String) {
        let png = XCUIScreen.main.screenshot().pngRepresentation
        try? png.write(to: URL(fileURLWithPath: shots).appendingPathComponent("\(name).png"))
    }

    /// The colour of one point of a picture of the screen (points from its top left): red, green and blue of 255.
    static func colour(_ shot: UIImage, at point: CGPoint) -> [Int] {
        guard let image = shot.cgImage else { return [] }
        let scale = CGFloat(image.width) / shot.size.width
        var pixel = [UInt8](repeating: 0, count: 4)
        let one = CGContext(
            data: &pixel, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        )
        // The picture drawn so that the point asked for lands on the one pixel there is (drawing counts from the bottom).
        let down = CGFloat(image.height) - point.y * scale - 1
        one?.draw(image, in: CGRect(x: -point.x * scale, y: -down, width: CGFloat(image.width), height: CGFloat(image.height)))
        return [Int(pixel[0]), Int(pixel[1]), Int(pixel[2])]
    }

    /// The top of a screen has no bar of its own (the canvas's Phone boards: the controls float over the page):
    /// behind the clock it is the page's ground, the colour of the page's lower left corner.
    static func noBarAtTheTop(_ what: String, file: StaticString = #filePath, line: UInt = #line) {
        let shot = XCUIScreen.main.screenshot().image
        let top = colour(shot, at: CGPoint(x: shot.size.width / 2, y: 6))
        let ground = colour(shot, at: CGPoint(x: 8, y: shot.size.height - 6))
        let apart = zip(top, ground).map { abs($0 - $1) }.max() ?? 255
        XCTAssertLessThanOrEqual(apart, 3, "\(what): the top is \(top), the page's ground \(ground)", file: file, line: line)
    }
}
