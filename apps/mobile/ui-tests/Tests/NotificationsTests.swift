import XCTest

/// Notifications (PLAN 160h, the canvas's "You on a phone", Notifications): the system asks after signing in to
/// a server that can notify the phone app; this copy, built without push as a free team's is, says so; with the
/// phone on the server (as Apple's token would put it), You's Notifications turns kinds on and off and sends a
/// test; a notification tapped opens its chat, and held, its Deny answers the approval; off again.
final class NotificationsTests: XCTestCase {
    override func setUp() { continueAfterFailure = false }

    private func starts(_ app: XCUIApplication, _ text: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", text)).firstMatch
    }

    private func value(_ element: XCUIElement, _ value: String) -> Bool {
        let done = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", value), object: element)
        return XCTWaiter.wait(for: [done], timeout: 10) == .completed
    }

    /// The server's notification for a new approval of Builder's, as the system shows it over the app.
    private func banner(_ springboard: XCUIApplication) -> XCUIElement {
        Phone.control("push/approval")
        let shown = springboard.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Builder needs your approval")).firstMatch
        Phone.waitFor(shown, 15, "the notification")
        return shown
    }

    func testNotifications() throws {
        try Phone.needServer()
        Phone.control("apns/on")
        addTeardownBlock { Phone.control("apns/off") }
        let app = Phone.app()
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        app.launch()
        Phone.signIn(app)

        // Asked once, after signing in. The simulator may have allowed OpenBot already (its settings say
        // authorized, granted by nobody): then the system does not ask, as on a phone that said yes before.
        let allow = springboard.alerts.buttons["Allow"]
        if allow.waitForExistence(timeout: 8) {
            Phone.save("notifications-0-ask")
            allow.tap()
        }
        Phone.waitFor(Phone.row(app, "Writer"), 20, "your bots")

        // This copy has no push (no-push.ts): the token asked for after signing in never comes (only that ask
        // finds it out), and Notifications says why.
        Phone.openYou(app)
        Phone.waitFor(starts(app, "Notifications, Off"), 10, "Notifications in You")
        starts(app, "Notifications, ").tap()
        Phone.waitFor(starts(app, "This copy of OpenBot was built without notifications"), 10, "built without")
        Phone.save("notifications-1-unbuilt")
        app.terminate()

        // The phone on the server, opened again: on, with what it is told.
        Phone.control("push/phone")
        app.launch()
        Phone.waitFor(Phone.row(app, "Writer"), 20, "your bots again")
        Phone.openYou(app)
        Phone.waitFor(starts(app, "Notifications, On"), 10, "Notifications on")
        starts(app, "Notifications, ").tap()
        let here = app.switches["This device"]
        Phone.waitFor(here, 10, "This device")
        XCTAssertTrue(value(here, "1"), "this device on")
        let replies = app.switches["Replies while OpenBot is closed"]
        Phone.waitFor(replies, 10, "what it is told")
        XCTAssertTrue(value(app.switches["Approvals"], "1"), "approvals")
        Phone.save("notifications-2-on")
        replies.tap()
        XCTAssertTrue(value(replies, "0"), "replies off")

        // A test: the server sends one to Apple (run.ts's stand-in).
        let before = Int(Phone.ask("apns/sent")) ?? 0
        starts(app, "Send a test").tap()
        let sent = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in (Int(Phone.ask("apns/sent")) ?? 0) > before }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [sent], timeout: 10), .completed, "the test went to Apple's push service")

        // Kept: back and in again, replies stay off.
        app.navigationBars.buttons.element(boundBy: 0).tap()
        starts(app, "Notifications, ").tap()
        Phone.waitFor(replies, 10, "what it is told again")
        XCTAssertTrue(value(replies, "0"), "replies still off")

        // A notification tapped: You goes, Builder's chat opens with its card.
        banner(springboard).tap()
        Phone.waitFor(app.buttons["Deny"], 15, "Builder's chat and its card")
        XCTAssertFalse(starts(app, "Notifications, ").exists, "You is gone")
        Phone.save("notifications-3-tapped")

        // Held: Deny answers it, and the card goes.
        banner(springboard).press(forDuration: 1.5)
        let deny = springboard.buttons["Deny"]
        Phone.waitFor(deny, 10, "the notification's Deny")
        Phone.save("notifications-4-held")
        deny.tap()
        if !app.buttons["Always allow"].waitForNonExistence(timeout: 15) {
            Phone.save("failed-the-card-is-answered")
            XCTFail("the card is answered; still waiting: \(Phone.ask("approvals"))")
        }

        // Off again, from your bots: the kinds go, and You says Off.
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Back to your bots")).firstMatch.tap()
        Phone.waitFor(Phone.row(app, "Writer"), 10, "your bots after the chat")
        Phone.openYou(app)
        starts(app, "Notifications, ").tap()
        Phone.waitFor(here, 10, "This device again")
        here.tap()
        XCTAssertTrue(value(here, "0"), "this device off")
        XCTAssertTrue(replies.waitForNonExistence(timeout: 5), "what it is told goes")
        app.navigationBars.buttons.element(boundBy: 0).tap()
        Phone.waitFor(starts(app, "Notifications, Off"), 10, "Off in You")
    }
}
