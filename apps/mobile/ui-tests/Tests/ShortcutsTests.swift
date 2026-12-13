import XCTest

/// A bot's shortcut (PLAN 160h4, the canvas's "Sharing, dictation and shortcuts on a phone"): held on the Home
/// Screen, OpenBot offers your bots ("Ask Writer", the first four of your list); one opens its chat. Ask a bot in
/// Shortcuts and Siri cannot be driven from here: run.ts checks that the build carries its App Intent.
final class ShortcutsTests: XCTestCase {
    override func setUp() { continueAfterFailure = false }

    func testABotsShortcut() throws {
        try Phone.needServer()
        let app = Phone.app()
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        app.launch()
        Phone.signIn(app)
        Phone.waitFor(Phone.row(app, "Writer"), 20, "your bots")
        sleep(2) // the shortcuts follow your bots, once they are here

        // OpenBot held where the system lists it: a new install is in the App Library, not on a Home Screen page,
        // so it is found by Search, whose app result offers the same shortcuts.
        XCUIDevice.shared.press(.home)
        springboard.swipeDown()
        // Search is an app of its own (com.apple.Spotlight); it opens with its field taking the keys.
        let spotlight = XCUIApplication(bundleIdentifier: "com.apple.Spotlight")
        Phone.waitFor(spotlight.keyboards.firstMatch, 10, "Search")
        spotlight.typeText("OpenBot")
        // The app, the top hit (not the field, whose text is the same).
        let icon = spotlight.icons["OpenBot"]
        let shown = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in icon.exists && icon.isHittable }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [shown], timeout: 10), .completed, "OpenBot in Search")
        // Its Shortcut and your bots are in Search too: the App Intent (Ask a bot) and the bots the app published.
        XCTAssertTrue(spotlight.cells["Ask a bot"].exists || spotlight.staticTexts["Ask a bot"].exists, "Ask a bot in Search")
        icon.press(forDuration: 1.5)
        // Its shortcuts, in whichever of the two shows the menu.
        let ask = [spotlight, springboard].map { $0.buttons["Ask Writer"] }.first { $0.waitForExistence(timeout: 5) } ?? springboard.buttons["Ask Writer"]
        Phone.waitFor(ask, 10, "Ask Writer among its shortcuts")
        Phone.save("shortcuts-0-held")
        ask.tap()

        // Writer's chat.
        Phone.waitFor(app.textViews.matching(NSPredicate(format: "label BEGINSWITH %@", "Message Writer")).firstMatch, 15, "Writer's chat")
        Phone.save("shortcuts-1-chat")
    }
}
