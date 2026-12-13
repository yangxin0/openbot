import XCTest

/// Your bots (PLAN 160c, the canvas's Phone board, "Your bots"): the bot that needs you first, your section,
/// the other bots, the hidden ones folded at the end; what waits and what is unread on each; the system's
/// search; holding a bot opens its menu, and Rename asks on a sheet. run.ts seeds Ops (asks for a vault
/// item), Writer (in Work), Planner (a reply not read) and Mailbox (hidden).
final class ListTests: XCTestCase {
    override func setUp() { continueAfterFailure = false }

    func testYourBotsAsTheBoardShowsThem() throws {
        try Phone.needServer()
        let app = Phone.app()
        app.launch()
        Phone.signIn(app)

        Phone.waitFor(Phone.row(app, "Ops"), 20, "the bot that needs you")
        sleep(1)
        Phone.save("list-0-bots")
        Phone.dump(app, "list-0-bots")
        // You and + float on the page: no bar behind them.
        Phone.noBarAtTheTop("your bots")
        for head in ["Needs you", "Work", "Other bots"] { XCTAssertTrue(Phone.any(app, head).exists, head) }
        XCTAssertEqual(Phone.row(app, "Ops").label, "Ops, Asks you, Asks for deploy-key", "what Ops asks for")
        XCTAssertEqual(Phone.row(app, "Planner").label, "Planner, Your week is planned: three focus blocks., 1 unread", "Planner's reply not read")
        XCTAssertFalse(Phone.row(app, "Mailbox").exists, "hidden bots are folded")

        // The hidden ones unfold.
        Phone.any(app, "Hidden, 1").tap()
        Phone.waitFor(Phone.row(app, "Mailbox"), 5, "the hidden bot")

        // Searching keeps the bots whose name has it.
        let search = app.searchFields.firstMatch
        Phone.waitFor(search, 5, "the search field")
        search.tap()
        search.typeText("plan")
        Phone.waitFor(Phone.row(app, "Planner"), 5, "Planner, found")
        XCTAssertFalse(Phone.row(app, "Writer").exists, "Writer is not what was looked for")
        Phone.save("list-1-search")
        Phone.dump(app, "list-1-search")
        // Leaving the search: Cancel, or on iOS 26 and later the round × beside the field.
        app.buttons.matching(NSPredicate(format: "label ==[c] %@ OR label ==[c] %@", "Cancel", "Close")).firstMatch.tap()

        // Holding a bot: its menu. Pin puts it under Pinned.
        let writer = Phone.row(app, "Writer")
        Phone.waitFor(writer, 5, "Writer, after searching")
        writer.press(forDuration: 1.2)
        Phone.waitFor(app.buttons["Pin"], 5, "the bot's menu")
        Phone.save("list-2-menu")
        app.buttons["Pin"].tap()
        Phone.waitFor(Phone.any(app, "Pinned"), 10, "Pinned")

        // Rename asks on a sheet (the list scrolled up first: the search field floats over its foot).
        app.swipeUp()
        Phone.row(app, "Mailbox").press(forDuration: 1.2)
        Phone.waitFor(app.buttons["Rename…"], 5, "Rename")
        app.buttons["Rename…"].tap()
        let name = app.textFields["Name"]
        Phone.waitFor(name, 5, "the name's sheet")
        name.clearText()
        name.typeText("Inbox")
        Phone.save("list-3-rename")
        app.buttons["Save"].tap()
        Phone.waitFor(Phone.row(app, "Inbox"), 10, "the new name")
    }
}
