import SwiftUI

/// The app the test bundle runs in; the tests drive OpenBot itself (dev.openbot.app).
@main
struct RunnerApp: App {
    var body: some Scene {
        WindowGroup { Text("Runs the tests of OpenBot's phone app.") }
    }
}
