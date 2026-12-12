import XCTest

/// Pictures and files full screen (PLAN 160g, the canvas's "Pictures and files on a phone"): your picture to
/// Keeper opened over everything, zoomed by a double tap and back, shared through the system's sheet, closed by
/// × and by a swipe down; then your file's text on a sheet. run.ts gives Keeper your picture and a file.
final class ViewTests: XCTestCase {
    override func setUp() { continueAfterFailure = false }

    private func starts(_ app: XCUIApplication, _ text: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", text)).firstMatch
    }

    func testPicturesAndFiles() throws {
        try Phone.needServer()
        let app = Phone.app()
        app.launch()
        Phone.signIn(app)
        Phone.open(app, "Keeper")
        let inChat = Phone.any(app, "Picture")
        Phone.waitFor(inChat, 15, "your picture in the chat")
        let composer = app.textViews.matching(NSPredicate(format: "label BEGINSWITH %@", "Message Keeper")).firstMatch

        // Over everything, with the web app's caption; a double tap zooms it, another fits it again.
        inChat.tap()
        let picture = app.images["Picture"]
        Phone.waitFor(picture, 10, "the picture full screen")
        XCTAssertTrue(starts(app, "You sent this, ").exists, "the caption")
        let fitted = picture.frame.width
        Phone.save("view-0-picture")
        picture.doubleTap()
        sleep(1)
        XCTAssertGreaterThan(picture.frame.width, fitted * 2, "zoomed in")
        Phone.save("view-1-zoomed")
        picture.doubleTap()
        sleep(1)
        XCTAssertEqual(picture.frame.width, fitted, accuracy: 2, "fitted again")

        // Share: the system's sheet; Copy closes it.
        app.buttons["Share"].tap()
        let copy = app.descendants(matching: .any)["Copy"].firstMatch
        Phone.waitFor(copy, 10, "the share sheet")
        Phone.save("view-2-share")
        copy.tap()
        XCTAssertTrue(copy.waitForNonExistence(timeout: 10), "the sheet goes")

        // × closes it; opened again, a swipe down does too.
        app.buttons["Close"].tap()
        Phone.waitFor(composer, 10, "the chat again")
        inChat.tap()
        Phone.waitFor(picture, 10, "the picture again")
        picture.swipeDown(velocity: .fast)
        Phone.waitFor(composer, 10, "the chat after a swipe down")

        // A file: its text on a sheet, with Share.
        let file = starts(app, "notes.md, ")
        Phone.waitFor(file, 10, "your file in the chat")
        file.tap()
        let text = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Ship on Friday.")).firstMatch
        Phone.waitFor(text, 15, "the file's text")
        XCTAssertTrue(app.buttons["Share"].isEnabled, "Share")
        Phone.save("view-3-file")
        app.buttons["Close"].tap()
        Phone.waitFor(composer, 10, "the chat at the end")
    }
}
