import XCTest

/// Cards in a phone chat (PLAN 160d2, the canvas's "Cards in a phone chat"): an approval answered with Allow,
/// a secret saved to the vault, and your picture fetched by its link. run.ts seeds Builder (a command waiting
/// for your approval, on a computer that answers "done") and Keeper (your picture, then a request for a secret).
final class CardsTests: XCTestCase {
    override func setUp() { continueAfterFailure = false }

    func testTheCardsThatWaitForYou() throws {
        try Phone.needServer()
        let app = Phone.app()
        app.launch()
        Phone.signIn(app)

        // An approval: the command, then Allow; the card goes once the server has the answer.
        Phone.open(app, "Builder")
        Phone.waitFor(Phone.any(app, "sudo systemctl restart api"), 15, "the command the card is for")
        for button in ["Deny", "Always allow", "Allow"] { XCTAssertTrue(app.buttons[button].exists, button) }
        Phone.save("cards-0-approval")
        app.buttons["Allow"].tap()
        XCTAssertTrue(app.buttons["Always allow"].waitForNonExistence(timeout: 15), "the card goes once it is answered")
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Back to your bots")).firstMatch.tap()

        // Your picture, fetched by its link; then a secret, saved to the vault.
        Phone.open(app, "Keeper")
        let picture = app.images["Picture"].firstMatch
        Phone.waitFor(picture, 15, "your picture")
        XCTAssertGreaterThan(picture.frame.width, 100, "the picture at its size")
        Phone.waitFor(Phone.any(app, "Keeper asks for deploy-key"), 10, "the vault request")
        let value = app.secureTextFields["Value"]
        value.tap()
        value.typeText("s3cret")
        Phone.save("cards-1-vault")
        app.buttons["Save to vault"].tap()
        XCTAssertTrue(Phone.any(app, "Keeper asks for deploy-key").waitForNonExistence(timeout: 15), "the card goes once the secret is saved")
        Phone.save("cards-2-done")
    }
}
