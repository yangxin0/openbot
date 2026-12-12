import XCTest

/// A bot's page and its parts (PLAN 160e, the canvas's "A bot's page on a phone"): opened from the bot at the
/// top of its chat, on a sheet; ⋯ (Pin, Copy ID, Save as template), Memory (add a fact, hold one to delete
/// it), Conversations (read along in a request from another bot), Permissions, and Edit (Save, and back
/// asking first when something changed). run.ts gives Writer three facts and a request from Planner.
final class PageTests: XCTestCase {
    override func setUp() { continueAfterFailure = false }

    private func starts(_ app: XCUIApplication, _ text: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", text)).firstMatch
    }

    private func back(_ app: XCUIApplication) {
        app.navigationBars.buttons.element(boundBy: 0).tap()
    }

    func testABotsPageAndItsParts() throws {
        try Phone.needServer()
        let app = Phone.app()
        app.launch()
        Phone.signIn(app)
        Phone.open(app, "Writer")

        // The bot at the top opens its page: Edit, and the rows of the board.
        app.buttons["Writer's page"].tap()
        Phone.waitFor(app.buttons["Edit"], 10, "Writer's page")
        Phone.waitFor(starts(app, "Memory, 3 facts"), 10, "the memory row with its count")
        for row in ["Computer", "Conversations, 2", "Model", "Permissions", "Routines", "Channels"] {
            XCTAssertTrue(starts(app, row).exists, row)
        }
        Phone.save("page-0-page")

        // ⋯: Pin or Unpin (ListTests may have pinned Writer; the menu says the other after), and Copy ID,
        // said over the sheet.
        app.buttons["More for Writer"].tap()
        Phone.waitFor(app.buttons["Copy ID"], 5, "the page's menu")
        for item in ["Mark as unread", "Hide from the list", "Save as template", "Clear chat…", "Delete bot…"] {
            XCTAssertTrue(app.buttons[item].exists, item)
        }
        Phone.save("page-1-menu")
        let pinned = app.buttons["Unpin"].exists
        let (now, after) = pinned ? ("Unpin", "Pin") : ("Pin", "Unpin")
        app.buttons[now].tap()
        app.buttons["More for Writer"].tap()
        Phone.waitFor(app.buttons[after], 5, "\(after) once it is \(pinned ? "unpinned" : "pinned")")
        app.buttons[after].tap()
        app.buttons["More for Writer"].tap()
        Phone.waitFor(app.buttons["Copy ID"], 5, "the page's menu again")
        app.buttons["Copy ID"].tap()
        Phone.waitFor(Phone.any(app, "ID copied."), 5, "the toast over the sheet")

        // Memory: add a fact, then hold one and delete it.
        starts(app, "Memory, ").tap()
        Phone.waitFor(Phone.any(app, "Publish only after Alex approves."), 10, "Writer's facts")
        let field = app.textFields["Add a fact the bot should know"]
        field.tap()
        field.typeText("Use British spelling.\n")
        Phone.waitFor(Phone.any(app, "Use British spelling."), 10, "the new fact")
        Phone.save("page-2-memory")
        Phone.any(app, "Posts stay under 900 words.").press(forDuration: 1.2)
        Phone.waitFor(app.buttons["Delete"], 5, "the fact's menu")
        app.buttons["Delete"].tap()
        XCTAssertTrue(Phone.any(app, "Posts stay under 900 words.").waitForNonExistence(timeout: 10), "the fact goes")
        back(app)

        // Conversations: the request from Planner, read along, with its label and the note.
        starts(app, "Conversations, ").tap()
        Phone.waitFor(starts(app, "Requests from Planner"), 10, "the request's conversation")
        XCTAssertTrue(starts(app, "Chat with you").exists, "the chat with you")
        Phone.save("page-3-conversations")
        starts(app, "Requests from Planner").tap()
        Phone.waitFor(Phone.any(app, "Request from Planner"), 10, "the request's label")
        XCTAssertTrue(starts(app, "Draft a short post").exists, "the request without the server's note")
        XCTAssertTrue(starts(app, "Requests from Planner. The bot answers them here").exists, "the note under it")
        Phone.save("page-4-thread")
        back(app)
        back(app)

        // Permissions: Allow for changing files holds once the server has it.
        starts(app, "Permissions").tap()
        let files = app.segmentedControls["Change files"]
        Phone.waitFor(files, 10, "the permissions")
        files.buttons["Allow"].tap()
        sleep(2)
        XCTAssertTrue(files.buttons["Allow"].isSelected, "Allow kept")
        Phone.save("page-5-permissions")
        files.buttons["Ask"].tap()
        back(app)

        // Edit: back with a change asks first; Save keeps the instructions.
        app.buttons["Edit"].tap()
        let name = app.textFields["Name"]
        Phone.waitFor(name, 10, "Edit")
        name.tap()
        name.typeText(" 2")
        back(app)
        Phone.waitFor(app.buttons["Discard"], 5, "the question before changes are lost")
        app.buttons["Discard"].tap()
        Phone.waitFor(app.buttons["Edit"], 5, "the page again")
        XCTAssertFalse(Phone.any(app, "Writer 2").exists, "the name as it was")
        app.buttons["Edit"].tap()
        // A field of many lines says its placeholder after its name.
        let role = app.textViews.matching(NSPredicate(format: "label BEGINSWITH %@", "Role and instructions")).firstMatch
        Phone.waitFor(role, 10, "Edit again")
        role.tap()
        role.typeText("You keep the blog.")
        Phone.save("page-6-edit")
        // The line being typed stays above the keyboard (on iOS 27 the keyboard is a view named inputView).
        let keys = app.otherElements["inputView"].firstMatch
        XCTAssertTrue(keys.exists, "the keyboard")
        XCTAssertLessThanOrEqual(role.frame.minY + 44, keys.frame.minY, "the line being typed above the keyboard")
        app.buttons["Save"].tap()
        Phone.waitFor(app.buttons["Edit"], 10, "the page after saving")
        app.buttons["Edit"].tap()
        Phone.waitFor(role, 10, "Edit after saving")
        XCTAssertEqual(role.value as? String, "You keep the blog.", "the instructions kept")
        back(app)

        // Save as template: from ⋯, on a sheet over the page; the toast says it is saved.
        app.buttons["More for Writer"].tap()
        Phone.waitFor(app.buttons["Save as template"], 5, "the page's menu")
        app.buttons["Save as template"].tap()
        Phone.waitFor(Phone.any(app, "Memories to include"), 10, "the template's sheet")
        Phone.save("page-7-template")
        app.buttons["Save"].tap()
        Phone.waitFor(Phone.any(app, "Saved Writer as a template."), 10, "the toast")

        // × goes back to the chat.
        app.buttons["Close"].tap()
        Phone.waitFor(app.textViews.matching(NSPredicate(format: "label BEGINSWITH %@", "Message Writer")).firstMatch, 10, "the chat")
    }
}
