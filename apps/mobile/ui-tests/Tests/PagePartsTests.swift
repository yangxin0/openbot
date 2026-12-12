import XCTest

/// A bot's routines, channels and computer (PLAN 160e2, the canvas's "A bot's page on a phone"): a switch, a
/// held routine's menu, a new routine made and deleted; a channel's code, ⋯ and its people; Add a channel's
/// services; the computer's parts, Change, and a pairing code. run.ts gives Builder (on mac-mini) two routines
/// and a test channel where Sam may write.
final class PagePartsTests: XCTestCase {
    override func setUp() { continueAfterFailure = false }

    private func starts(_ app: XCUIApplication, _ text: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", text)).firstMatch
    }

    private func back(_ app: XCUIApplication) {
        app.navigationBars.buttons.element(boundBy: 0).tap()
    }

    func testRoutinesChannelsAndTheComputer() throws {
        try Phone.needServer()
        let app = Phone.app()
        app.launch()
        Phone.signIn(app)
        Phone.open(app, "Builder")
        app.buttons["Builder's page"].tap()
        Phone.waitFor(starts(app, "Routines, 1 on"), 10, "the routines row with how many are on")

        // Routines: a switch, Copy its URL from a held one, and a new one made, then deleted after asking.
        starts(app, "Routines, ").tap()
        let morning = app.switches["Morning report on"]
        Phone.waitFor(morning, 10, "Builder's routines")
        XCTAssertEqual(morning.value as? String, "0", "the morning report is off")
        let row = starts(app, "Morning report, ")
        XCTAssertEqual(morning.frame.midY, row.frame.midY, accuracy: 2, "the switch in the middle of its row")
        XCTAssertTrue(starts(app, "Morning report, Weekdays at 8:00 (Berlin)").exists, "when it runs")
        morning.tap()
        XCTAssertTrue(waitValue(morning, "1"), "on once the server has it")
        Phone.save("parts-0-routines")
        starts(app, "Publish queue").press(forDuration: 1.2)
        Phone.waitFor(app.buttons["Copy its URL"], 5, "the routine's menu")
        XCTAssertTrue(app.buttons["Run now"].exists, "Run now")
        app.buttons["Copy its URL"].tap()
        Phone.waitFor(Phone.any(app, "URL copied."), 5, "the toast")
        starts(app, "Create a routine").tap()
        let name = app.textFields["Name"]
        Phone.waitFor(name, 10, "the new routine's sheet")
        name.tap()
        name.typeText("Weekly notes")
        app.segmentedControls["Trigger"].buttons["When a URL is called"].tap()
        Phone.waitFor(starts(app, "You get a secret URL"), 5, "what a URL routine does")
        let task = app.textViews.matching(NSPredicate(format: "label BEGINSWITH %@", "What should the bot do?")).firstMatch
        task.tap()
        task.typeText("/say Noted.")
        Phone.save("parts-1-new-routine")
        app.buttons["Create"].tap()
        Phone.waitFor(starts(app, "Weekly notes, When its URL is called"), 10, "the new routine in the list")
        starts(app, "Weekly notes").press(forDuration: 1.2)
        Phone.waitFor(app.buttons["Delete"], 5, "the new routine's menu")
        app.buttons["Delete"].tap()
        Phone.waitFor(app.alerts.buttons["Delete"], 5, "the question before it goes")
        app.alerts.buttons["Delete"].tap()
        XCTAssertTrue(starts(app, "Weekly notes").waitForNonExistence(timeout: 10), "the routine goes")
        morning.tap()
        XCTAssertTrue(waitValue(morning, "0"), "the morning report off again")
        back(app)

        // Channels: the channel and who may write; a code with Copy; ⋯ turns it off and on; × removes Sam.
        Phone.waitFor(starts(app, "Channels, 1"), 10, "the channels row")
        starts(app, "Channels, ").tap()
        Phone.waitFor(Phone.any(app, "Family chat"), 10, "the channel")
        XCTAssertTrue(Phone.any(app, "Connected").exists, "it works")
        XCTAssertTrue(starts(app, "@sam").exists, "Sam may write")
        app.buttons["Link my account"].tap()
        Phone.waitFor(starts(app, "Send OB-"), 10, "the one-time code's hint")
        XCTAssertTrue(starts(app, "Send OB-").label.contains("The code works once, for 15 minutes."), "what the code is for")
        app.buttons["Copy the code"].tap()
        Phone.waitFor(Phone.any(app, "Code copied."), 5, "the toast")
        Phone.save("parts-2-channels")
        app.buttons["More for Family chat"].tap()
        Phone.waitFor(app.buttons["Turn off"], 5, "the channel's menu")
        XCTAssertTrue(app.buttons["Remove"].exists, "Remove")
        app.buttons["Turn off"].tap()
        Phone.waitFor(Phone.any(app, "Off"), 10, "the channel off")
        app.buttons["More for Family chat"].tap()
        Phone.waitFor(app.buttons["Turn on"], 5, "the channel's menu again")
        app.buttons["Turn on"].tap()
        Phone.waitFor(Phone.any(app, "Connected"), 10, "the channel on again")
        app.buttons["Remove @sam"].tap()
        Phone.waitFor(starts(app, "Nobody can talk to the bot here yet"), 10, "nobody left")

        // Add a channel: each service's steps and fields; Cancel leaves it.
        starts(app, "Add a channel").tap()
        let service = app.segmentedControls["Service"]
        Phone.waitFor(service, 10, "the services")
        XCTAssertTrue(app.secureTextFields["Bot token"].exists, "Telegram's token")
        XCTAssertTrue(starts(app, "In Telegram, open @BotFather").exists, "Telegram's steps")
        Phone.save("parts-3-add-channel")
        service.buttons["Slack"].tap()
        Phone.waitFor(app.secureTextFields["App-level token"], 5, "Slack's second token")
        service.buttons["Email"].tap()
        Phone.waitFor(app.textFields["IMAP server"], 5, "Email's servers")
        // The sheet's Add (the chat's + under the sheet is called Add too).
        XCTAssertFalse(app.navigationBars["Add a channel"].buttons["Add"].isEnabled, "Add waits for the fields")
        app.buttons["Cancel"].tap()
        Phone.waitFor(starts(app, "Add a channel"), 5, "the channels again")
        back(app)

        // The computer: online, its parts in the web app's words; Change moves the bot; a pairing code.
        starts(app, "Computer, mac-mini").tap()
        Phone.waitFor(starts(app, "mac-mini, Online"), 10, "the computer")
        for part in ["Desktop, This computer has no screen", "Browser, No Chrome, Edge or Chromium found", "Agents, None installed"] {
            XCTAssertTrue(starts(app, part).exists, part)
        }
        Phone.save("parts-4-computer")
        app.buttons["Change the computer"].tap()
        Phone.waitFor(app.buttons["No computer (chat only)"], 5, "the computers")
        app.buttons["No computer (chat only)"].tap()
        Phone.waitFor(starts(app, "No computer, It can chat but not run commands"), 10, "no computer")
        app.buttons["Choose the computer"].tap()
        Phone.waitFor(app.buttons["mac-mini"], 5, "the computers again")
        app.buttons["mac-mini"].tap()
        Phone.waitFor(starts(app, "mac-mini, Online"), 10, "on mac-mini again")
        app.buttons["Change the computer"].tap()
        Phone.waitFor(app.buttons["Add a computer"], 5, "Add a computer")
        app.buttons["Add a computer"].tap()
        Phone.waitFor(app.buttons["Create pairing code"], 10, "the pairing sheet")
        app.buttons["Create pairing code"].tap()
        Phone.waitFor(starts(app, "Pairing code "), 10, "the code")
        XCTAssertTrue(starts(app, "Valid for 15 minutes").exists, "how long it lasts")
        XCTAssertTrue(starts(app, "openbot-computer join http").exists, "the command")
        app.buttons["Copy: With the agent already installed"].tap()
        Phone.waitFor(Phone.any(app, "Command copied."), 5, "the toast")
        Phone.save("parts-5-pairing")
        app.buttons["Close"].tap()

        // The working folder is kept when the field is left.
        let folder = app.textFields["Working folder"]
        Phone.waitFor(folder, 10, "the computer again")
        Phone.type("~/builds", into: folder)
        folder.typeText("\n")
        back(app)
        starts(app, "Computer, mac-mini").tap()
        Phone.waitFor(folder, 10, "the computer once more")
        XCTAssertEqual(folder.value as? String, "~/builds", "the folder kept")
    }

    /// Waits up to 10 s for a switch to say on ("1") or off ("0").
    private func waitValue(_ element: XCUIElement, _ value: String) -> Bool {
        let done = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", value), object: element)
        return XCTWaiter.wait(for: [done], timeout: 10) == .completed
    }
}
