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

        Phone.open(app, "Writer")
        Phone.waitFor(Phone.any(app, "The opening now starts with watching a bot work."), 15, "Writer's chat")
        // Back says how many other chats wait unread (Planner, Notes, and any the other tests left).
        let back = app.buttons.matching(NSPredicate(format: "label MATCHES %@", "Back to your bots, [0-9]+ unread")).firstMatch
        Phone.waitFor(back, 5, "back, with the chats that wait unread")
        sleep(1)
        Phone.save("chat-0-chat")
        Phone.dump(app, "chat-0-chat")
        // Back, the bot and ⋯ float over the messages: no bar behind them.
        Phone.noBarAtTheTop("a chat")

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
        let answer = Phone.any(app, "The opening now starts with watching a bot work.")
        let before = answer.frame
        field.tap()
        field.typeText("/say Hello from the phone.")
        sleep(1)
        Phone.save("chat-1-typing")
        let keyboard = app.keyboards.firstMatch
        if keyboard.exists {
            XCTAssertLessThanOrEqual(field.frame.maxY, keyboard.frame.minY + 1, "the composer stays above the keyboard")
            // Nothing slides or leaves a gap: a chat short enough to stay above the composer keeps its place
            // (it once jumped up under the top, leaving the gap over the composer).
            if before.maxY < field.frame.minY {
                XCTAssertEqual(answer.frame.minY, before.minY, accuracy: 1, "a short chat keeps its place when the keyboard opens")
            }
        }
        app.buttons["Send"].tap()
        Phone.waitFor(Phone.any(app, "Hello from the phone."), 20, "the bot's answer")
        Phone.save("chat-2-answer")

        // A long chat: the newest lines first, earlier ones as you scroll up.
        back.tap()
        Phone.open(app, "Notes")
        Phone.waitFor(Phone.any(app, "line 200."), 15, "the newest line")
        // Earlier lines pass beneath back, the bot and ⋯, and fade there: still no bar.
        sleep(1)
        Phone.save("chat-3-beneath")
        Phone.noBarAtTheTop("a long chat")
        // The newest line rests clear of the fade over the composer (which begins 64 over it): it is never dimmed.
        let notes = app.textViews.matching(NSPredicate(format: "label BEGINSWITH %@", "Message Notes")).firstMatch
        XCTAssertLessThanOrEqual(Phone.any(app, "line 200.").frame.maxY, notes.frame.minY - 60, "the newest line rests clear of the fade")
        XCTAssertFalse(Phone.any(app, "line 1.").exists, "the first line is not loaded yet")
        for _ in 0 ..< 60 where !Phone.any(app, "line 1.").exists {
            app.swipeDown(velocity: .fast)
        }
        Phone.waitFor(Phone.any(app, "line 1."), 10, "the first line, by scrolling up")
        Phone.save("chat-3-earlier")
    }

    /// Steps that are done are one line, and the answer follows it as any row follows another: no room is kept
    /// for cards that do not wait (each step once kept 12 points of its own; 29 steps left a third of a screen).
    func testDoneStepsKeepNoRoomOfTheirOwn() throws {
        try Phone.needServer()
        let app = Phone.app()
        app.launch()
        Phone.signIn(app)

        Phone.open(app, "Fetcher")
        let answer = Phone.any(app, "The rate is 518.71.")
        Phone.waitFor(answer, 15, "Fetcher's answer")
        // Whatever kind the system makes the line (it opens and closes the steps).
        let steps = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "12 steps")).firstMatch
        sleep(1)
        Phone.save("chat-4-steps")
        Phone.dump(app, "chat-4-steps")
        Phone.waitFor(steps, 5, "the steps' line")
        // A row of the chat is 14 under the one over it; the answer's words sit inside its bubble.
        let room = answer.frame.minY - steps.frame.maxY
        XCTAssertLessThan(room, 40, "the answer follows the steps' line (\(room) points between them)")
    }

    /// What a bot sent you shows under its words (the canvas's "A bot sends you a picture or a file"): the picture
    /// 220 wide, which opens full screen saying who sent it; then the file's card, which opens its text.
    func testWhatTheBotSentShowsUnderItsWords() throws {
        try Phone.needServer()
        let app = Phone.app()
        app.launch()
        Phone.signIn(app)

        Phone.open(app, "Courier")
        let words = Phone.any(app, "Here are the rates for 9 December.")
        Phone.waitFor(words, 15, "Courier's answer")
        let picture = app.buttons["Picture"].firstMatch
        let card = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "rates.csv")).firstMatch
        Phone.waitFor(picture, 10, "the picture it sent")
        Phone.waitFor(card, 5, "the file it sent")
        sleep(1)
        Phone.save("chat-5-sent")
        Phone.dump(app, "chat-5-sent")
        XCTAssertGreaterThan(picture.frame.minY, words.frame.maxY, "the picture is under the words")
        XCTAssertGreaterThan(card.frame.minY, picture.frame.maxY, "the file is under the picture")
        XCTAssertEqual(picture.frame.width, 220, accuracy: 1, "the picture is 220 wide")
        XCTAssertLessThan(picture.frame.minX, 40, "on the bot's side")

        picture.tap()
        let caption = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Courier sent this")).firstMatch
        Phone.waitFor(caption, 10, "the picture, full screen, saying who sent it")
        Phone.save("chat-5-picture")
        app.buttons["Close"].firstMatch.tap()
        Phone.waitFor(card, 10, "back in the chat")
        card.tap()
        Phone.waitFor(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "SGD,518.71")).firstMatch, 15, "the file's text")
        Phone.save("chat-5-file")
    }

    /// A reply whose list is wider than its other lines: the bubble takes the list's width, and all of the list
    /// stays in it and above the composer (a list once kept the width of the short line over it, and its last
    /// item ran out of the bubble and under the composer).
    func testAListWiderThanTheLinesOverIt() throws {
        try Phone.needServer()
        let app = Phone.app()
        app.launch()
        Phone.signIn(app)

        Phone.open(app, "Writer")
        let field = app.textViews.matching(NSPredicate(format: "label BEGINSWITH %@", "Message Writer")).firstMatch
        Phone.waitFor(field, 15, "the composer")
        field.tap()
        let bullets = [
            "Refresh the numbers of one account once (read only)",
            "List what one account used (requests, tokens, cost)",
            "Find out why account 61 went missing (the audit log may say)",
        ]
        field.typeText("/say Done, that is all.\\n\\nIf you want, I can:\\n\\n" + bullets.map { "- \($0)" }.joined(separator: "\\n"))
        app.buttons["Send"].tap()
        let items = bullets.map { app.staticTexts[$0].firstMatch }
        let inItsBubble = { (when: String) in
            for (i, item) in items.enumerated() {
                // The short line's own words are 126 points wide: the list was squeezed into that.
                XCTAssertGreaterThan(item.frame.width, 200, "\(when): item \(i + 1) has the bubble's whole width")
                XCTAssertLessThanOrEqual(item.frame.height, 50, "\(when): item \(i + 1) takes two lines at most")
                if i > 0 {
                    XCTAssertLessThanOrEqual(items[i - 1].frame.maxY, item.frame.minY + 1, "\(when): item \(i + 1) begins under item \(i)")
                }
            }
            XCTAssertLessThanOrEqual(items[2].frame.maxY, field.frame.minY, "\(when): the last item ends above the composer")
        }

        // As it arrives, over the keyboard.
        Phone.waitFor(items[2], 20, "the bot's list")
        sleep(2)
        Phone.save("chat-4-list")
        inItsBubble("as it arrives")

        // And at rest, the chat opened again.
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Back to your bots")).firstMatch.tap()
        Phone.open(app, "Writer")
        Phone.waitFor(items[2], 15, "the list, the chat opened again")
        sleep(1)
        Phone.save("chat-4-list-again")
        inItsBubble("opened again")
    }
}
