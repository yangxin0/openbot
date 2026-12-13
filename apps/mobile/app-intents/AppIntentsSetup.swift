internal import ExpoAppIntents
internal import ExpoModulesCore

/// Registered Expo inline module that wires app-target App Intents code to expo-app-intents.
/// Do not change the name of this class.
final class AppIntentsSetup: Module {
  public func definition() -> ExpoModulesCore.ModuleDefinition {
    Name("AppIntentsSetup")
    // Your bots changed (src/shortcuts.ts published them): Siri learns their names for "Ask <bot> in OpenBot".
    Function("botsChanged") {
      OpenBotShortcuts.updateAppShortcutParameters()
    }
  }
}
