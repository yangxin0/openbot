import XCTest

/// Watching on a phone (PLAN 160g2, the canvas's "Watching on a phone"): the web app's own live view, alone in a
/// web view over everything, signed in by a page ticket. From a step Watcher hands over (Take over) and from its
/// computer (Watch on its desktop); the live view's close button closes it. run.ts's studio-mac has a screen and a
/// browser but sends no picture, so the view says why it has none.
final class WatchTests: XCTestCase {
    override func setUp() { continueAfterFailure = false }

    private func starts(_ app: XCUIApplication, _ text: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", text)).firstMatch
    }

    /// The live view in its web view, at the part it opened on, saying why it has no picture; closed by its own button.
    private func liveView(_ app: XCUIApplication, _ part: String, says why: String, _ shot: String) {
        let page = app.webViews.firstMatch
        Phone.waitFor(page, 15, "the web view")
        // Its parts are toggles to the system (pressed or not), whatever kind it makes them.
        let parts = ["Desktop", "Browser", "Agents"].map { page.descendants(matching: .any)[$0].firstMatch }
        Phone.waitFor(page.descendants(matching: .any)[part].firstMatch, 20, "the live view's \(part)")
        XCTAssertTrue(parts.allSatisfy { $0.exists }, "its parts")
        Phone.waitFor(page.staticTexts[why], 15, "why there is no picture")
        XCTAssertFalse(page.textFields["Message Watcher"].exists, "nothing but the live view")
        Phone.save(shot)
        page.buttons["Close"].tap()
        XCTAssertTrue(page.waitForNonExistence(timeout: 10), "the web view closes with the live view")
    }

    func testWatchingOnThePhone() throws {
        try Phone.needServer()
        Phone.control("studio/on")
        addTeardownBlock { Phone.control("studio/off") }
        let app = Phone.app()
        app.launch()
        Phone.signIn(app)

        // A step handed over: Take over opens the live view of its browser.
        Phone.open(app, "Watcher")
        let takeOver = app.buttons["Take over"]
        Phone.waitFor(takeOver, 15, "the hand-over card")
        XCTAssertTrue(takeOver.isEnabled, "Take over is there to press")
        takeOver.tap()
        liveView(app, "Browser", says: "Waiting for the first picture…", "watch-0-take-over")
        Phone.waitFor(app.buttons["Take over"], 10, "the chat again")

        // Its computer: Watch on its desktop.
        app.buttons["Watcher's page"].tap()
        Phone.waitFor(starts(app, "Computer, studio-mac"), 10, "Watcher's page")
        starts(app, "Computer, studio-mac").tap()
        let watch = app.buttons["Watch the desktop"]
        Phone.waitFor(watch, 10, "Watch on its desktop")
        Phone.save("watch-1-computer")
        watch.tap()
        // studio-mac does not stream its desktop (no `stream`): the view says so.
        liveView(app, "Desktop", says: "This computer cannot show its desktop as video.", "watch-2-desktop")
        Phone.waitFor(app.buttons["Watch the desktop"], 10, "its computer again")
    }
}
