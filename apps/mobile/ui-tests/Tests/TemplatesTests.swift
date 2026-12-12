import XCTest

/// Templates (PLAN 160f4, the canvas's "You on a phone"): yours in the list, one opened with what it would give a
/// bot, a share link made, copied and revoked, the gallery on and off, Delete's question, and Create a bot,
/// which opens New bot with it chosen and then the new bot's chat. run.ts gives the template Release notes.
final class TemplatesTests: XCTestCase {
    override func setUp() { continueAfterFailure = false }

    private func starts(_ app: XCUIApplication, _ text: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", text)).firstMatch
    }

    private func back(_ app: XCUIApplication) {
        app.navigationBars.buttons.element(boundBy: 0).tap()
    }

    func testTemplates() throws {
        try Phone.needServer()
        let app = Phone.app()
        app.launch()
        Phone.signIn(app)
        Phone.waitFor(Phone.row(app, "Writer"), 20, "your bots")
        Phone.openYou(app)
        Phone.waitFor(app.buttons["Templates"], 10, "Templates in You")
        app.buttons["Templates"].tap()
        let row = starts(app, "Release notes, Writes the week's release notes.")
        Phone.waitFor(row, 10, "the template in yours")
        Phone.save("templates-0-list")

        // What it would give a bot.
        row.tap()
        Phone.waitFor(app.buttons["Create a bot"], 10, "the template")
        XCTAssertTrue(starts(app, "Model, the server's default").exists, "its model")
        XCTAssertTrue(Phone.any(app, "You write the release notes.").exists, "its instructions")
        Phone.save("templates-1-template")

        // A share link: made and copied, then revoked after asking.
        app.buttons["Share link"].tap()
        Phone.waitFor(Phone.any(app, "No links yet."), 10, "the share sheet")
        app.buttons["Create a link"].tap()
        Phone.waitFor(Phone.any(app, "Link created and copied."), 10, "the toast")
        Phone.waitFor(starts(app, "Share link http"), 10, "the link")
        Phone.save("templates-2-share")
        app.buttons["Revoke the link"].tap()
        Phone.waitFor(app.alerts.buttons["Revoke"], 5, "the question")
        app.alerts.buttons["Revoke"].tap()
        Phone.waitFor(Phone.any(app, "No links yet."), 10, "the link gone")
        app.buttons["Done"].tap()

        // The gallery, on and off.
        Phone.waitFor(app.buttons["Add to the gallery"], 10, "the template again")
        app.buttons["Add to the gallery"].tap()
        Phone.waitFor(app.buttons["Remove from the gallery"], 10, "in the gallery")
        app.buttons["Remove from the gallery"].tap()
        Phone.waitFor(app.buttons["Add to the gallery"], 10, "out of the gallery")

        // Delete asks first (and is not done here).
        app.buttons["Delete"].tap()
        Phone.waitFor(app.alerts.buttons["Cancel"], 5, "the question")
        app.alerts.buttons["Cancel"].tap()

        // Create a bot: New bot with it chosen; Create opens the new bot's chat, every sheet gone. (The + on your
        // bots, under the sheet, is called Create a bot too.)
        app.scrollViews.buttons["Create a bot"].tap()
        Phone.waitFor(starts(app, "Start from, Release notes"), 10, "New bot with the template")
        app.navigationBars["New bot"].buttons["Create"].tap()
        let composer = app.textViews.matching(NSPredicate(format: "label BEGINSWITH %@", "Message Release notes")).firstMatch
        Phone.waitFor(composer, 15, "the new bot's chat")
        XCTAssertFalse(app.buttons["Templates"].exists, "You is gone")
    }
}
