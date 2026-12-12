import XCTest

/// The vault (PLAN 160f3, the canvas's "You on a phone"): a secret added for Writer, its placeholder copied,
/// its use changed to "without asking" and saved, its empty use log, and Delete after asking.
final class VaultTests: XCTestCase {
    override func setUp() { continueAfterFailure = false }

    private func starts(_ app: XCUIApplication, _ text: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", text)).firstMatch
    }

    private func back(_ app: XCUIApplication) {
        app.navigationBars.buttons.element(boundBy: 0).tap()
    }

    func testTheVault() throws {
        try Phone.needServer()
        let app = Phone.app()
        app.launch()
        Phone.signIn(app)
        Phone.waitFor(Phone.row(app, "Writer"), 20, "your bots")
        app.buttons["You"].tap()
        Phone.waitFor(starts(app, "Vault, "), 10, "Vault in You")
        starts(app, "Vault, ").tap()
        Phone.waitFor(starts(app, "Add to the vault"), 10, "the vault")

        // A secret for Writer: Add waits for a name and a value.
        starts(app, "Add to the vault").tap()
        let kind = app.segmentedControls["Kind"]
        Phone.waitFor(kind, 10, "the sheet")
        kind.buttons["Secret"].tap()
        let bar = app.navigationBars["Add to the vault"]
        XCTAssertFalse(bar.buttons["Add"].isEnabled, "Add waits")
        let name = app.textFields["Name"]
        name.tap()
        name.typeText("github-token")
        let value = app.secureTextFields["Value"]
        value.tap()
        value.typeText("s3cret")
        Phone.any(app, "Writer").tap()
        Phone.save("vault-0-add")
        bar.buttons["Add"].tap()
        let row = starts(app, "github-token, Secret, Writer may use it")
        Phone.waitFor(row, 10, "the new secret in the vault")
        Phone.save("vault-1-list")

        // Its placeholder, copied; then each use without asking, saved.
        row.tap()
        Phone.waitFor(starts(app, "Placeholder {{vault:github-token}}"), 10, "its placeholder")
        app.buttons["Copy the placeholder"].tap()
        Phone.waitFor(Phone.any(app, "Placeholder copied."), 5, "the toast")
        app.buttons["Allow those bots without asking"].tap()
        Phone.save("vault-2-item")
        app.buttons["Save"].tap()
        Phone.waitFor(starts(app, "github-token, Secret, Used without asking"), 10, "used without asking")

        // Its use log, empty; then Delete, after asking.
        starts(app, "github-token, ").tap()
        Phone.waitFor(app.buttons["Use log"], 10, "the item again")
        app.buttons["Use log"].tap()
        Phone.waitFor(Phone.any(app, "No bot has used it yet."), 10, "the empty log")
        back(app)
        app.swipeUp()
        app.buttons["Delete"].tap()
        Phone.waitFor(app.alerts.buttons["Delete"], 5, "the question")
        app.alerts.buttons["Delete"].tap()
        XCTAssertTrue(starts(app, "github-token, ").waitForNonExistence(timeout: 10), "the secret goes")
    }
}
