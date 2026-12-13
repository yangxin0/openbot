import XCTest

/// Sharing into a bot (PLAN 160h2, the canvas's "Sharing, dictation and shortcuts on a phone"): OpenBot in the
/// system's share sheet, here for Keeper's picture opened in OpenBot itself (run.ts gives Keeper your picture); the
/// share extension opens the app with it, on the web app's Send to a bot; Send gives it to Writer and opens its chat.
final class ShareTests: XCTestCase {
    override func setUp() { continueAfterFailure = false }

    func testSharingAPictureIntoABot() throws {
        try Phone.needServer()
        let app = Phone.app()
        app.launch()
        Phone.signIn(app)
        Phone.open(app, "Keeper")
        let inChat = Phone.any(app, "Picture")
        Phone.waitFor(inChat, 15, "your picture in Keeper's chat")
        inChat.tap()
        Phone.waitFor(app.images["Picture"], 10, "the picture full screen")

        // The system's share sheet: OpenBot among its apps.
        app.buttons["Share"].tap()
        let openBot = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "OpenBot")).firstMatch
        Phone.waitFor(openBot, 10, "OpenBot in the share sheet")
        Phone.save("share-0-sheet")
        openBot.tap()

        // Send to a bot: the picture, your bots, the first ticked.
        Phone.waitFor(app.staticTexts["Shared from another app."], 20, "Send to a bot")
        Phone.waitFor(app.images["Picture"], 10, "the shared picture")
        let writer = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Writer")).firstMatch
        Phone.waitFor(writer, 5, "Writer among your bots")
        writer.tap()
        XCTAssertTrue(app.buttons["Writer, chosen"].waitForExistence(timeout: 5), "Writer ticked")
        let message = app.textViews["Message"]
        Phone.type("For the release notes.", into: message)
        Phone.save("share-1-send-to")
        app.buttons["Send"].tap()

        // Writer's chat, with what was sent.
        Phone.waitFor(app.textViews.matching(NSPredicate(format: "label BEGINSWITH %@", "Message Writer")).firstMatch, 10, "Writer's chat")
        Phone.waitFor(Phone.any(app, "For the release notes."), 10, "the message in Writer's chat")
        XCTAssertTrue(Phone.any(app, "Picture").exists, "its picture")
        Phone.save("share-2-sent")
    }
}
