import XCTest

/// A chat on the phone (PLAN 160d, the canvas's Phone board, "A chat" and "Typing"): opened from your bots;
/// back says how many other chats wait unread; the composer rides on the keyboard; a message goes and the
/// bot's answer comes; earlier lines come as you scroll up. run.ts seeds Writer's chat, Planner's unread reply
/// and Notes, a chat of 200 lines.
final class ChatTests: XCTestCase {
    override func setUp() { continueAfterFailure = false }

    func testAChatAsTheBoardShowsIt() throws {
        try Phone.needServer()
        let app = Phone.app()
        app.launch()
        Phone.signIn(app)

        let writer = Phone.row(app, "Writer")
        Phone.waitFor(writer, 20, "Writer in your bots")
        writer.tap()
        Phone.waitFor(Phone.any(app, "The opening now starts with watching a bot work."), 15, "Writer's chat")
        Phone.waitFor(Phone.any(app, "Back to your bots, 2 unread"), 5, "back, with the two chats that wait unread")
        sleep(1)
        Phone.save("chat-0-chat")
        Phone.dump(app, "chat-0-chat")

        // ⋯: the model and its effort.
        let more = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "The model: ")).firstMatch
        Phone.waitFor(more, 5, "⋯, the model")
        more.tap()
        Phone.waitFor(app.buttons["Effort"], 5, "the model menu")
        Phone.save("chat-0-model")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()

        // Typing: the composer rides on the keyboard.
        let field = app.textViews.matching(NSPredicate(format: "label BEGINSWITH %@", "Message Writer")).firstMatch
        Phone.waitFor(field, 5, "the composer")
        field.tap()
        field.typeText("/say Hello from the phone.")
        sleep(1)
        Phone.save("chat-1-typing")
        let keyboard = app.keyboards.firstMatch
        if keyboard.exists {
            XCTAssertLessThanOrEqual(field.frame.maxY, keyboard.frame.minY + 1, "the composer stays above the keyboard")
        }
        app.buttons["Send"].tap()
        Phone.waitFor(Phone.any(app, "Hello from the phone."), 20, "the bot's answer")
        Phone.save("chat-2-answer")

        // A long chat: the newest lines first, earlier ones as you scroll up.
        app.buttons["Back to your bots, 2 unread"].tap()
        let notes = Phone.row(app, "Notes")
        Phone.waitFor(notes, 10, "Notes in your bots")
        notes.tap()
        Phone.waitFor(Phone.any(app, "line 200."), 15, "the newest line")
        XCTAssertFalse(Phone.any(app, "line 1.").exists, "the first line is not loaded yet")
        for _ in 0 ..< 60 where !Phone.any(app, "line 1.").exists {
            app.swipeDown(velocity: .fast)
        }
        Phone.waitFor(Phone.any(app, "line 1."), 10, "the first line, by scrolling up")
        Phone.save("chat-3-earlier")
    }
}
