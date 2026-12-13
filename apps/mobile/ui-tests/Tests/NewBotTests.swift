import XCTest

/// A new bot (PLAN 160e3, the canvas's "A bot's page on a phone", A new bot): + on your bots opens the sheet;
/// a blank bot with its name, a shape and its role, whose chat opens on Create; then one from a template, which
/// says what it starts with and needs no name. run.ts gives a template, Release notes.
final class NewBotTests: XCTestCase {
    override func setUp() { continueAfterFailure = false }

    private func starts(_ app: XCUIApplication, _ text: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", text)).firstMatch
    }

    private func composer(_ app: XCUIApplication, _ name: String) -> XCUIElement {
        app.textViews.matching(NSPredicate(format: "label BEGINSWITH %@", "Message \(name)")).firstMatch
    }

    func testANewBotBlankAndFromATemplate() throws {
        try Phone.needServer()
        let app = Phone.app()
        app.launch()
        Phone.signIn(app)
        Phone.waitFor(Phone.row(app, "Writer"), 20, "your bots")

        // A blank bot: Create waits for a name; a shape, the role, then its chat.
        app.buttons["Create a bot"].tap()
        let bar = app.navigationBars["New bot"]
        Phone.waitFor(bar, 10, "the new bot's sheet")
        sleep(1)
        Phone.save("newbot-0-open")
        XCTAssertFalse(bar.buttons["Create"].isEnabled, "Create waits for a name")
        let name = app.textFields["Name"]
        name.tap()
        name.typeText("Scribe")
        Phone.any(app, "cloud").tap()
        XCTAssertTrue(Phone.any(app, "cloud").isSelected, "the shape chosen")
        Phone.waitFor(starts(app, "Start from, a blank bot"), 10, "where it starts from")
        starts(app, "Model, ").tap()
        Phone.waitFor(app.buttons["The server's default"], 5, "the models")
        app.buttons["The server's default"].tap()
        let role = app.textViews.matching(NSPredicate(format: "label BEGINSWITH %@", "Role and instructions")).firstMatch
        role.tap()
        role.typeText("You take notes.")
        Phone.save("newbot-0-blank")
        bar.buttons["Create"].tap()
        Phone.waitFor(composer(app, "Scribe"), 15, "Scribe's chat")

        // Its page has the role it was given.
        app.buttons["Scribe's page"].tap()
        Phone.waitFor(app.buttons["Edit"], 10, "Scribe's page")
        app.buttons["Edit"].tap()
        let kept = app.textViews.matching(NSPredicate(format: "label BEGINSWITH %@", "Role and instructions")).firstMatch
        Phone.waitFor(kept, 10, "Edit")
        XCTAssertEqual(kept.value as? String, "You take notes.", "the role kept")
        app.navigationBars.buttons.element(boundBy: 0).tap()
        app.buttons["Close"].tap()
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Back to your bots")).firstMatch.tap()

        // From a template: what it starts with, no role field, and its name from the template.
        app.buttons["Create a bot"].tap()
        Phone.waitFor(starts(app, "Start from, "), 10, "the sheet again")
        starts(app, "Start from, ").tap()
        Phone.waitFor(app.buttons["Release notes"], 5, "the templates")
        app.buttons["Release notes"].tap()
        Phone.waitFor(starts(app, "Writes the week's release notes. A bot made from a template starts with every permission on Ask"), 5, "the template's note")
        XCTAssertFalse(app.textViews.matching(NSPredicate(format: "label BEGINSWITH %@", "Role and instructions")).firstMatch.exists, "no role field")
        XCTAssertTrue(starts(app, "Model, The server's default").exists, "the model's first choice")
        Phone.save("newbot-1-template")
        XCTAssertTrue(bar.buttons["Create"].isEnabled, "no name needed")
        bar.buttons["Create"].tap()
        Phone.waitFor(composer(app, "Release notes"), 15, "the chat of the bot from the template")
    }
}
