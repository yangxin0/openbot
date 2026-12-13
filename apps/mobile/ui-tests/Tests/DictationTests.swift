import XCTest

/// Dictation (PLAN 160h3, the canvas's "Sharing, dictation and shortcuts on a phone"): Dictate beside Send asks
/// once for the microphone and speech recognition, then listens ("Listening…" in the field, the button inverted);
/// tapped again, it stops. A simulator has no voice to hear, so what is said is the shared core's test
/// (test/dictation-words.test.ts).
final class DictationTests: XCTestCase {
    override func setUp() { continueAfterFailure = false }

    func testDictate() throws {
        try Phone.needServer()
        let app = Phone.app()
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        app.launch()
        Phone.signIn(app)
        Phone.open(app, "Writer")
        let dictate = app.buttons["Dictate"]
        Phone.waitFor(dictate, 10, "Dictate beside Send")
        XCTAssertTrue(app.buttons["Send"].exists, "Send beside it")
        Phone.save("dictate-0-composer")

        // Asked once: the microphone, then speech recognition (the simulator may have answered already).
        dictate.tap()
        for _ in 0 ..< 2 {
            let allow = springboard.alerts.buttons.matching(NSPredicate(format: "label IN %@", ["Allow", "OK"])).firstMatch
            if allow.waitForExistence(timeout: 6) { allow.tap() }
        }

        // Listening: the button says how to stop, the field what it does. A recognizer that stops by itself says why
        // (a simulator's may have no speech service): never silence.
        let stop = app.buttons["Stop dictating"]
        let why = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Dictation stopped: ")).firstMatch
        let either = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in stop.exists || why.exists }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [either], timeout: 10), .completed, "listening, or why not")
        Phone.save("dictate-1-listening")
        if stop.exists {
            XCTAssertTrue(app.textViews.matching(NSPredicate(format: "placeholderValue == %@", "Listening…")).firstMatch.exists, "Listening…")
            stop.tap()
        }
        Phone.waitFor(app.buttons["Dictate"], 10, "Dictate again")
    }
}
