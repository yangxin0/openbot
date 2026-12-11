import XCTest

/// The phone layout around the keyboard, in the app's real WebView (PLAN 159a). An iPhone showed the app
/// shrunk to the top half after the keyboard, slid down under a light band, and the composer high above
/// the keyboard. Needs a server (OPENBOT_TEST_SERVER) with the account alex / password123 and a bot;
/// pictures of each moment go to OPENBOT_SHOTS.
final class PhoneScreenTests: XCTestCase {
    func testTheKeyboardComesAndGoes() throws {
        let env = ProcessInfo.processInfo.environment
        guard let server = env["OPENBOT_TEST_SERVER"] else { throw XCTSkip("No test server (OPENBOT_TEST_SERVER).") }
        let shots = env["OPENBOT_SHOTS"] ?? NSTemporaryDirectory()
        let app = XCUIApplication()
        app.launchArguments = ["-OpenBotServer", server]
        app.launch()
        let web = app.webViews.firstMatch
        let composer = web.textViews.firstMatch
        // Signed out at first: sign in.
        let user = web.textFields.firstMatch
        if user.waitForExistence(timeout: 15), !web.staticTexts["Writer"].exists {
            user.tap()
            user.typeText("alex")
            let password = web.secureTextFields.firstMatch
            password.tap()
            password.typeText("password123\n")
        }
        // Your bots first (PLAN 159b), then a bot's chat.
        let writer = web.staticTexts["Writer"].firstMatch
        XCTAssertTrue(writer.waitForExistence(timeout: 20), "your bots")
        sleep(2)
        save("0-bots", shots)
        writer.tap()
        XCTAssertTrue(composer.waitForExistence(timeout: 20), "the chat's composer")
        sleep(2)
        save("1-chat", shots)
        composer.tap()
        sleep(2)
        save("2-keyboard", shots)
        composer.typeText("Now make it shorter")
        sleep(1)
        save("3-typing", shots)
        // The keyboard goes when the messages are touched.
        web.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.35)).tap()
        sleep(2)
        save("4-after", shots)
    }

    private func save(_ name: String, _ dir: String) {
        let png = XCUIScreen.main.screenshot().pngRepresentation
        try? png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
    }
}
