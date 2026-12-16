import XCTest

/// You (PLAN 160f, the canvas's "You on a phone"): from your initial on your bots; the theme, Change password,
/// devices and this server; the lock with Face ID (run.ts enrolls a face on the simulator and makes it match);
/// another server and back; then Sign out and signing in again, which shows your bots.
final class YouTests: XCTestCase {
    override func setUp() { continueAfterFailure = false }

    private func starts(_ app: XCUIApplication, _ text: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", text)).firstMatch
    }

    private func back(_ app: XCUIApplication) {
        app.navigationBars.buttons.element(boundBy: 0).tap()
    }

    func testYouAndItsParts() throws {
        try Phone.needServer()
        let app = Phone.app()
        app.launch()
        Phone.signIn(app)
        Phone.waitFor(Phone.row(app, "Writer"), 20, "your bots")

        // You: your account, the devices, and the app's own rows.
        Phone.openYou(app)
        for row in ["Devices, ", "Theme, Follow system", "Bots' eyes, Looking up", "This server", "Choose another server", "Sign out"] {
            XCTAssertTrue(starts(app, row).exists, row)
        }
        XCTAssertTrue(app.switches["Lock with Face ID"].exists, "the lock's switch")
        Phone.save("you-0-you")

        // The theme: Light, at once; then as the system has it again.
        starts(app, "Theme, ").tap()
        Phone.waitFor(app.buttons["Light"], 10, "the themes")
        app.buttons["Light"].tap()
        Phone.waitFor(app.buttons["Light, chosen"], 5, "Light chosen")
        Phone.save("you-1-theme-light")
        back(app)
        Phone.waitFor(starts(app, "Theme, Light"), 5, "You says Light")
        starts(app, "Theme, ").tap()
        Phone.waitFor(app.buttons["Follow system"], 10, "the themes again")
        app.buttons["Follow system"].tap()
        back(app)

        // Bots' eyes: a phone that never chose shows Looking up; each its own look, at once; then looking up again.
        starts(app, "Bots' eyes, ").tap()
        Phone.waitFor(app.buttons["Looking up, chosen"], 10, "bots' eyes, Looking up chosen")
        app.buttons["Each its own look"].tap()
        Phone.waitFor(app.buttons["Each its own look, chosen"], 5, "Each its own look chosen")
        Phone.save("you-1-eyes-own")
        back(app)
        Phone.waitFor(starts(app, "Bots' eyes, Each its own look"), 5, "You says Each its own look")
        starts(app, "Bots' eyes, ").tap()
        Phone.waitFor(app.buttons["Looking up"], 10, "bots' eyes again")
        app.buttons["Looking up"].tap()
        Phone.waitFor(app.buttons["Looking up, chosen"], 5, "Looking up chosen")
        back(app)
        Phone.waitFor(starts(app, "Bots' eyes, Looking up"), 5, "You says Looking up")

        // Account: a wrong current password is said; the right one changes it (to the same, for the other tests).
        starts(app, "alex, ").tap()
        let current = app.secureTextFields["Current password"]
        Phone.waitFor(current, 10, "the account")
        current.tap()
        current.typeText("wrong-password")
        let password = app.secureTextFields["New password"]
        password.tap()
        password.typeText("password123")
        app.buttons["Change password"].tap()
        Phone.waitFor(Phone.any(app, "The current password is wrong."), 10, "what was wrong")
        Phone.save("you-2-account")
        current.tap()
        current.clearText()
        current.typeText("password123")
        app.buttons["Change password"].tap()
        Phone.waitFor(Phone.any(app, "Password changed."), 10, "the toast")

        // Devices: this one first; signing out every other one asks first (and is not done here).
        starts(app, "Devices, ").tap()
        Phone.waitFor(starts(app, "OpenBot app, This device"), 10, "this device")
        Phone.save("you-3-devices")
        if starts(app, "Sign out everywhere else").exists {
            starts(app, "Sign out everywhere else").tap()
            Phone.waitFor(app.alerts.buttons["Cancel"], 5, "the question")
            app.alerts.buttons["Cancel"].tap()
        }
        back(app)

        // This server: its version, address and providers.
        starts(app, "This server").tap()
        Phone.waitFor(starts(app, "Version, "), 10, "this server")
        XCTAssertTrue(starts(app, "Model providers, ").exists, "its providers")
        Phone.save("you-4-server")
        back(app)

        // The lock: on, then OpenBot started again asks for Face ID; a matching face opens your bots.
        Phone.control("face-id/enrolled")
        app.switches["Lock with Face ID"].tap()
        app.terminate()
        app.launch()
        let locked = Phone.any(app, "OpenBot is locked")
        Phone.waitFor(locked, 15, "the lock")
        // The first time, the system asks whether OpenBot may use Face ID.
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        if springboard.buttons["Allow"].waitForExistence(timeout: 3) { springboard.buttons["Allow"].tap() }
        if springboard.buttons["OK"].waitForExistence(timeout: 1) { springboard.buttons["OK"].tap() }
        Phone.save("you-5-locked")
        sleep(1)
        Phone.control("face-id/match")
        if locked.exists, !locked.waitForNonExistence(timeout: 5) {
            app.buttons["Unlock"].tap()
            sleep(1)
            Phone.control("face-id/match")
        }
        XCTAssertTrue(locked.waitForNonExistence(timeout: 10), "unlocked by the face")
        Phone.waitFor(Phone.row(app, "Writer"), 10, "your bots after unlocking")
        Phone.openYou(app)
        app.switches["Lock with Face ID"].tap()
        Phone.control("face-id/none")

        // Another server: your servers show; this one opens again, signed in.
        starts(app, "Choose another server").tap()
        Phone.waitFor(Phone.any(app, "Your servers"), 10, "your servers")
        Phone.save("you-6-servers")
        starts(app, "127.0.0.1").tap()
        Phone.waitFor(Phone.row(app, "Writer"), 20, "your bots on this server again")

        // Sign out, then sign in again: your bots, not a session dropped as it came.
        Phone.openYou(app)
        starts(app, "Sign out").tap()
        Phone.waitFor(Phone.any(app, "Your servers"), 10, "your servers after signing out")
        starts(app, "127.0.0.1").tap()
        let username = app.textFields["Username"]
        Phone.waitFor(username, 10, "signing in")
        Phone.type("alex", into: username)
        let secret = app.secureTextFields["Password"]
        secret.tap()
        secret.typeText("password123\n")
        Phone.notNow(app, 4)
        Phone.waitFor(Phone.row(app, "Writer"), 20, "your bots after signing in again")
        sleep(3)
        XCTAssertTrue(Phone.row(app, "Writer").exists, "still signed in a moment later")
    }
}
