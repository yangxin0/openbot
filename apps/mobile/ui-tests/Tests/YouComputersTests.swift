import XCTest

/// Your computers (PLAN 160f2, the canvas's "You on a phone"): the list in You, a computer's details (its parts'
/// switches, what is missing, the command to run there, rename, remove), adding one, and Fix on a bot's
/// computer. run.ts's mac-mini is a Linux computer with a shell only: no screen, no browser, no agents.
final class YouComputersTests: XCTestCase {
    override func setUp() { continueAfterFailure = false }

    private func starts(_ app: XCUIApplication, _ text: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", text)).firstMatch
    }

    private func back(_ app: XCUIApplication) {
        app.navigationBars.buttons.element(boundBy: 0).tap()
    }

    private func waitValue(_ element: XCUIElement, _ value: String) -> Bool {
        let done = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", value), object: element)
        return XCTWaiter.wait(for: [done], timeout: 10) == .completed
    }

    func testYourComputers() throws {
        try Phone.needServer()
        let app = Phone.app()
        app.launch()
        Phone.signIn(app)
        Phone.waitFor(Phone.row(app, "Writer"), 20, "your bots")

        // The list: mac-mini, online, its system and who uses it.
        app.buttons["You"].tap()
        Phone.waitFor(starts(app, "Computers, 1"), 10, "Computers in You")
        starts(app, "Computers, ").tap()
        Phone.waitFor(starts(app, "mac-mini, Online, Linux, used by Builder"), 10, "mac-mini in the list")
        Phone.save("computers-0-list")

        // Its details: no screen, no browser (amber), no agents; each part with its switch.
        starts(app, "mac-mini, ").tap()
        Phone.waitFor(app.switches["Agents"], 10, "mac-mini's details")
        XCTAssertEqual(app.textFields["Computer name"].value as? String, "mac-mini", "its name")
        XCTAssertTrue(starts(app, "This computer has no screen").exists, "the desktop")
        XCTAssertTrue(starts(app, "No Chrome, Edge or Chromium found, Install one there").exists, "the browser")
        Phone.save("computers-1-details")

        // Add an agent: the command to run there, with Copy.
        app.buttons["Add an agent"].tap()
        Phone.waitFor(starts(app, "openbot-computer agents add"), 10, "the command")
        XCTAssertTrue(starts(app, "Run this on mac-mini").exists, "what it is for")
        app.buttons["Copy the command"].tap()
        Phone.waitFor(Phone.any(app, "Command copied."), 5, "the toast")
        Phone.save("computers-2-command")
        app.buttons["Close"].tap()

        // A part off hides its rows; on again, they are back.
        let agents = app.switches["Agents"]
        Phone.waitFor(agents, 10, "the details again")
        agents.tap()
        XCTAssertTrue(waitValue(agents, "0"), "agents off")
        XCTAssertTrue(app.buttons["Add an agent"].waitForNonExistence(timeout: 5), "its rows go")
        agents.tap()
        XCTAssertTrue(waitValue(agents, "1"), "agents on again")
        Phone.waitFor(app.buttons["Add an agent"], 5, "its rows again")

        // Rename, kept when the field is left; then the name as it was, for the other tests.
        let name = app.textFields["Computer name"]
        Phone.type("mac-mini 2", into: name)
        name.typeText("\n")
        Phone.waitFor(app.navigationBars["mac-mini 2"], 10, "the new name")
        Phone.type("mac-mini", into: name)
        name.typeText("\n")
        Phone.waitFor(app.navigationBars["mac-mini"], 10, "the name again")

        // Remove asks first (and is not done here).
        app.swipeUp()
        starts(app, "Remove computer").tap()
        Phone.waitFor(app.alerts.buttons["Cancel"], 5, "the question")
        XCTAssertTrue(app.alerts.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Its agent is disconnected")).firstMatch.exists)
        app.alerts.buttons["Cancel"].tap()
        back(app)

        // Add a computer: the pairing sheet, for no bot.
        starts(app, "Add a computer").tap()
        Phone.waitFor(app.buttons["Create pairing code"], 10, "the pairing sheet")
        app.buttons["Create pairing code"].tap()
        Phone.waitFor(starts(app, "Pairing code "), 10, "the code")
        app.buttons["Close"].tap()
        back(app)
        app.buttons["Close"].tap()

        // Fix on a bot's computer opens the same details in the bot's sheet.
        Phone.open(app, "Builder")
        app.buttons["Builder's page"].tap()
        Phone.waitFor(starts(app, "Computer, mac-mini"), 10, "Builder's page")
        starts(app, "Computer, mac-mini").tap()
        Phone.waitFor(app.buttons["Fix: Browser"], 10, "Fix on the browser")
        Phone.save("computers-3-fix")
        app.buttons["Fix: Browser"].tap()
        Phone.waitFor(app.switches["Browser"], 10, "the details from Fix")
        XCTAssertTrue(starts(app, "No Chrome, Edge or Chromium found").exists, "what is missing")
    }
}
