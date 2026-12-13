import XCTest

/// Signing in on a phone (PLAN 160b, the canvas's "Signing in on a phone"): your server, then your name and
/// password; what is wrong is said under its field; the session is kept, so the app opens on your bots next
/// time, and shows them from what it saved when the server cannot be reached.
final class SignInTests: XCTestCase {
    override func setUp() { continueAfterFailure = false }

    func testYourServerThenSignInThenYourBots() throws {
        try Phone.needServer()
        let app = Phone.app()
        app.launch()

        // Your server: an address that is none, then one where nothing answers.
        let address = app.textFields["Server address"]
        Phone.waitFor(address, 20, "the server's address")
        Phone.save("signin-0-server")
        // Typed and checked before Return: keys can be lost on a busy Mac.
        Phone.type("not an address at all", into: address)
        address.typeText("\n")
        Phone.waitFor(app.staticTexts["That is not a server address."], 5, "That is not a server address")
        Phone.type("http://127.0.0.1:9", into: address)
        address.typeText("\n")
        Phone.waitFor(app.staticTexts["No OpenBot server answers at http://127.0.0.1:9."], 15, "No OpenBot server answers at http")
        Phone.save("signin-1-no-server")

        // The test server: signing in, a wrong password first.
        Phone.type(Phone.server, into: address)
        address.typeText("\n")
        let username = app.textFields["Username"]
        Phone.waitFor(username, 15, "the sign-in screen")
        username.tap()
        username.typeText("alex")
        let password = app.secureTextFields["Password"]
        password.tap()
        password.typeText("wrong password")
        Phone.save("signin-2-typing")
        password.typeText("\n")
        Phone.waitFor(app.staticTexts["Wrong username or password."], 15, "Wrong username or password")
        password.clearText()
        password.typeText("password123\n")
        let notNow = app.buttons["Not Now"]
        if notNow.waitForExistence(timeout: 4) { notNow.tap() }

        // Your bots.
        Phone.waitFor(Phone.row(app, "Writer"), 20, "your bots")
        XCTAssertTrue(Phone.row(app, "Planner").exists)
        Phone.save("signin-3-bots")

        // Opened again: straight to your bots, the session kept in the keychain.
        app.terminate()
        app.launch()
        Phone.waitFor(Phone.row(app, "Writer"), 20, "your bots, without signing in")

        // Opened again while the server cannot be reached: your bots from what the phone saved.
        app.terminate()
        Phone.control("stop")
        app.launch()
        Phone.waitFor(Phone.row(app, "Writer"), 20, "your bots, from the phone's copy")
        XCTAssertFalse(app.textFields["Server address"].exists, "still signed in while the server is away")
        Phone.save("signin-4-offline")

        // The server is back: the app finds it by itself and follows it live again.
        Phone.control("start")
        Phone.control("bots/Researcher")
        Phone.waitFor(Phone.row(app, "Researcher"), 40, "a bot made while the phone looked, once the server is back")
    }
}

extension XCUIElement {
    /// Deletes what a field holds.
    func clearText() {
        tap()
        guard let text = value as? String, !text.isEmpty, text != placeholderValue else { return }
        typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: text.count))
    }
}
